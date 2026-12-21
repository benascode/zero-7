// Package stock moves existing stock into zero-7: it reads and writes the stock file
// (CSV), creates missing products through the quick capture of the commerce core and
// books the opening stock in the inventory service.
package stock

import (
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Columns of the stock file in the order Write uses. Read accepts any order; gtin,
// product, category and price_chf are required.
var Columns = []string{
	"gtin", "product", "category", "brand", "age_group", "gender", "season", "size", "color",
	"price_chf", "vat", "shop", "storeroom", "unit_cost_chf", "min_stock", "supplier",
}

var requiredColumns = []string{"gtin", "product", "category", "price_chf"}

// Values of the catalogue structure (apps/api/src/scripts/catalog-structure.ts).
var (
	categories = []string{"baby", "kids", "shoes", "toys", "strollers"}
	ageGroups  = []string{"a0", "a1", "a4", "a8", "a12"}
	genders    = []string{"girls", "boys", "unisex"}
	vatRates   = []string{"8.1", "2.6", "0"}
)

// Row is one variant of the stock file.
type Row struct {
	Line     int // line in the file; 0 for exported rows
	GTIN     string
	Product  string
	Category string // facet value code of "category"
	Brand    string
	AgeGroup string // facet value code of "age-group"
	Gender   string // facet value code of "gender"
	Season   string
	Size     string
	Color    string
	Price    int    // Rappen including VAT
	VAT      string // one of vatRates
	Shop     int
	Store    int  // storeroom
	UnitCost *int // Rappen excluding VAT
	MinStock *int
	Supplier string
}

// productKey groups the rows of one product.
func (r Row) productKey() string {
	return r.Product + "\x00" + r.Brand + "\x00" + r.Category
}

const (
	maxRows      = 20000
	maxName      = 200
	maxOption    = 40
	maxText      = 100
	maxQuantity  = 100_000
	maxRappen    = 100_000_000
	maxErrorList = 20
)

var chf = regexp.MustCompile(`^(\d{1,7})(?:\.(\d{1,2}))?$`)

// ParseCHF reads an amount like "24.90" into Rappen.
func ParseCHF(s string) (int, error) {
	m := chf.FindStringSubmatch(s)
	if m == nil {
		return 0, fmt.Errorf("amount %q: want francs like 24.90", s)
	}
	francs, _ := strconv.Atoi(m[1])
	frac := m[2]
	if len(frac) == 1 {
		frac += "0"
	}
	rappen := 0
	if frac != "" {
		rappen, _ = strconv.Atoi(frac)
	}
	return francs*100 + rappen, nil
}

// FormatCHF writes Rappen as francs, e.g. 2490 as "24.90".
func FormatCHF(rappen int) string {
	return fmt.Sprintf("%d.%02d", rappen/100, rappen%100)
}

// ValidGTIN checks length (8, 12, 13 or 14 digits) and check digit.
func ValidGTIN(code string) bool {
	if !slices.Contains([]int{8, 12, 13, 14}, len(code)) {
		return false
	}
	sum := 0
	for i := len(code) - 1; i >= 0; i-- {
		c := code[i]
		if c < '0' || c > '9' {
			return false
		}
		if i == len(code)-1 {
			continue
		}
		d := int(c - '0')
		if (len(code)-1-i)%2 == 1 {
			d *= 3
		}
		sum += d
	}
	return int(code[len(code)-1]-'0') == (10-sum%10)%10
}

// gtin14 is the comparable form of a code (the forms of one code differ only by leading
// zeros); invalid codes stay as they are.
func gtin14(code string) string {
	if len(code) > 14 {
		return code
	}
	return strings.Repeat("0", 14-len(code)) + code
}

// Read parses and checks a stock file. Lines starting with # are comments. All errors
// are reported at once (up to 20), with their line numbers.
func Read(in io.Reader) ([]Row, error) {
	r := csv.NewReader(in)
	r.Comment = '#'
	r.TrimLeadingSpace = true
	r.ReuseRecord = false
	header, err := r.Read()
	if err != nil {
		return nil, fmt.Errorf("stock file: header: %w", err)
	}
	col := map[string]int{}
	for i, h := range header {
		h = strings.TrimSpace(strings.TrimPrefix(h, "\ufeff"))
		if !slices.Contains(Columns, h) {
			return nil, fmt.Errorf("stock file: unknown column %q", h)
		}
		if _, dup := col[h]; dup {
			return nil, fmt.Errorf("stock file: column %q twice", h)
		}
		col[h] = i
	}
	for _, c := range requiredColumns {
		if _, ok := col[c]; !ok {
			return nil, fmt.Errorf("stock file: column %q missing", c)
		}
	}

	var rows []Row
	var errs []error
	fail := func(line int, format string, a ...any) {
		errs = append(errs, fmt.Errorf("line %d: %s", line, fmt.Sprintf(format, a...)))
	}
	for {
		rec, err := r.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, fmt.Errorf("stock file: %w", err)
		}
		line, _ := r.FieldPos(0)
		if len(rows) >= maxRows {
			return nil, fmt.Errorf("stock file: more than %d rows", maxRows)
		}
		get := func(name string) string {
			if i, ok := col[name]; ok && i < len(rec) {
				return strings.TrimSpace(rec[i])
			}
			return ""
		}
		row := Row{
			Line: line, GTIN: get("gtin"), Product: strings.Join(strings.Fields(get("product")), " "),
			Category: get("category"), Brand: get("brand"), AgeGroup: get("age_group"),
			Gender: get("gender"), Season: get("season"), Size: get("size"), Color: get("color"),
			VAT: get("vat"), Supplier: get("supplier"),
		}
		if row.VAT == "" {
			row.VAT = "8.1"
		}
		for _, m := range checkRow(&row, get) {
			fail(line, "%s", m)
		}
		rows = append(rows, row)
	}
	if len(rows) == 0 && len(errs) == 0 {
		return nil, errors.New("stock file: no rows")
	}
	errs = append(errs, checkGroups(rows)...)
	if len(errs) > 0 {
		if len(errs) > maxErrorList {
			errs = append(errs[:maxErrorList], fmt.Errorf("... and %d more", len(errs)-maxErrorList))
		}
		return nil, errors.Join(errs...)
	}
	return rows, nil
}

// checkRow fills the numbers of row and returns what is wrong with it.
func checkRow(row *Row, get func(string) string) []string {
	var msgs []string
	bad := func(format string, a ...any) { msgs = append(msgs, fmt.Sprintf(format, a...)) }
	if !ValidGTIN(row.GTIN) {
		bad("gtin %q: needs 8, 12, 13 or 14 digits with a valid check digit", row.GTIN)
	}
	if row.Product == "" || len(row.Product) > maxName {
		bad("product: required, at most %d characters", maxName)
	}
	oneOf := func(name, v string, allowed []string, required bool) {
		if (v != "" || required) && !slices.Contains(allowed, v) {
			bad("%s %q: want one of %s", name, v, strings.Join(allowed, ", "))
		}
	}
	oneOf("category", row.Category, categories, true)
	oneOf("age_group", row.AgeGroup, ageGroups, false)
	oneOf("gender", row.Gender, genders, false)
	oneOf("vat", row.VAT, vatRates, true)
	for name, v := range map[string]string{"brand": row.Brand, "season": row.Season, "supplier": row.Supplier} {
		if len(v) > maxText {
			bad("%s: at most %d characters", name, maxText)
		}
	}
	for name, v := range map[string]string{"size": row.Size, "color": row.Color} {
		if len(v) > maxOption {
			bad("%s: at most %d characters", name, maxOption)
		}
	}
	if p, err := ParseCHF(get("price_chf")); err != nil || p == 0 || p > maxRappen {
		bad("price_chf %q: required, above 0", get("price_chf"))
	} else {
		row.Price = p
	}
	count := func(name string) (int, bool) {
		s := get(name)
		if s == "" {
			return 0, false
		}
		n, err := strconv.Atoi(s)
		if err != nil || n < 0 || n > maxQuantity {
			bad("%s %q: whole number from 0 to %d", name, s, maxQuantity)
			return 0, false
		}
		return n, true
	}
	row.Shop, _ = count("shop")
	row.Store, _ = count("storeroom")
	if n, ok := count("min_stock"); ok {
		row.MinStock = &n
	}
	if s := get("unit_cost_chf"); s != "" {
		if c, err := ParseCHF(s); err != nil || c > maxRappen {
			bad("unit_cost_chf %q: francs like 12.50", s)
		} else {
			row.UnitCost = &c
		}
	}
	return msgs
}

// checkGroups checks that the rows of one product fit together: same attributes, the
// same option kinds (size, colour) and every option combination once. A product
// without options has exactly one variant.
func checkGroups(rows []Row) []error {
	var errs []error
	first := map[string]Row{}
	options := map[string]bool{}
	codes := map[string]int{}
	for _, r := range rows {
		if line, dup := codes[gtin14(r.GTIN)]; dup && r.GTIN != "" {
			errs = append(errs, fmt.Errorf("line %d: gtin %s already on line %d", r.Line, r.GTIN, line))
		}
		codes[gtin14(r.GTIN)] = r.Line
		f, seen := first[r.productKey()]
		if !seen {
			first[r.productKey()] = r
			options[r.productKey()+"\x00"+r.Size+"\x00"+r.Color] = true
			continue
		}
		switch {
		case r.AgeGroup != f.AgeGroup || r.Gender != f.Gender || r.Season != f.Season:
			errs = append(errs, fmt.Errorf("line %d: age_group, gender and season must match line %d (same product)", r.Line, f.Line))
		case (r.Size == "") != (f.Size == "") || (r.Color == "") != (f.Color == ""):
			errs = append(errs, fmt.Errorf("line %d: size and color must be set like on line %d (same product)", r.Line, f.Line))
		case r.Size == "" && r.Color == "":
			errs = append(errs, fmt.Errorf("line %d: a product without size or color has one row only (see line %d)", r.Line, f.Line))
		case options[r.productKey()+"\x00"+r.Size+"\x00"+r.Color]:
			errs = append(errs, fmt.Errorf("line %d: size %q and color %q twice for this product", r.Line, r.Size, r.Color))
		}
		options[r.productKey()+"\x00"+r.Size+"\x00"+r.Color] = true
	}
	return errs
}

// Write writes rows as a stock file with all columns.
func Write(out io.Writer, rows []Row) error {
	w := csv.NewWriter(out)
	if err := w.Write(Columns); err != nil {
		return err
	}
	optional := func(p *int, f func(int) string) string {
		if p == nil {
			return ""
		}
		return f(*p)
	}
	for _, r := range rows {
		rec := []string{
			r.GTIN, r.Product, r.Category, r.Brand, r.AgeGroup, r.Gender, r.Season, r.Size, r.Color,
			FormatCHF(r.Price), r.VAT, strconv.Itoa(r.Shop), strconv.Itoa(r.Store),
			optional(r.UnitCost, FormatCHF), optional(r.MinStock, strconv.Itoa), r.Supplier,
		}
		if err := w.Write(rec); err != nil {
			return err
		}
	}
	w.Flush()
	return w.Error()
}
