package stock

import (
	"context"
	"errors"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"time"
)

// ImportOptions control an import.
type ImportOptions struct {
	// Reference of the opening-stock bookings, e.g. "opening-stock".
	Reference string
	// DryRun checks the file against the catalogue and reports, without changing anything.
	DryRun bool
	// Update brings name, facets, price and VAT of existing variants in line with the file.
	Update bool
	Log    io.Writer
}

// Summary counts what an import did (or would do in a dry run).
type Summary struct {
	Products int // products created
	Variants int // variants created (including those of new products)
	Existing int // variants already in the catalogue
	Updated  int // existing variants whose master data was changed (Update)
	Imported int // variants whose opening stock was booked
	Skipped  int // variants with earlier bookings: their stock was left alone
}

// stockBatch is the most variants per opening-stock request (the service takes 1000).
const stockBatch = 500

// facet is a facet of the catalogue with its values by code and by lower-case name.
type facet struct {
	id     string
	byCode map[string]string
	byName map[string]string
}

type catalogue struct {
	facets map[string]*facet
	tax    map[string]string // VAT rate ("8.1") -> tax category id
}

type variantRef struct {
	ID      string `json:"id"`
	SKU     string `json:"sku"`
	Product struct {
		ID string `json:"id"`
	} `json:"product"`
}

// Import creates the missing products and variants (quick capture: drafts in the default
// channel, sku = GTIN) and books the opening stock of all rows. Rows are matched by GTIN,
// so repeating an import creates nothing twice and books no stock twice. With Update, the
// master data of existing variants follows the file as well.
func Import(ctx context.Context, c *Client, rows []Row, o ImportOptions) (Summary, error) {
	var sum Summary
	cat, err := waitForCatalogue(ctx, c)
	if err != nil {
		return sum, err
	}
	for _, r := range rows {
		if _, ok := cat.tax[r.VAT]; !ok {
			return sum, fmt.Errorf("line %d: no tax category with %s %% VAT in the catalogue", r.Line, r.VAT)
		}
		if _, ok := cat.facets["category"].byCode[r.Category]; !ok {
			return sum, fmt.Errorf("line %d: category %q missing in the catalogue (run db:populate)", r.Line, r.Category)
		}
	}

	refs := make([]*variantRef, len(rows))
	var order []string
	groups := map[string][]int{}
	for i, r := range rows {
		if _, ok := groups[r.productKey()]; !ok {
			order = append(order, r.productKey())
		}
		groups[r.productKey()] = append(groups[r.productKey()], i)
	}
	// All GTINs first: with --update, rows of one existing product must form one group,
	// else two groups would update the same product one after the other (last one wins).
	resolved := make([]*variantRef, len(rows))
	for i := range rows {
		ref, err := variantByGTIN(ctx, c, rows[i].GTIN)
		if err != nil {
			return sum, fmt.Errorf("line %d: %w", rows[i].Line, err)
		}
		resolved[i] = ref
	}
	// Both directions before the first write: one group never spans two existing products.
	for _, key := range order {
		productID, first := "", -1
		for _, i := range groups[key] {
			ref := resolved[i]
			if ref == nil {
				continue
			}
			if productID != "" && ref.Product.ID != productID {
				return sum, fmt.Errorf("line %d: %s belongs to another product than the other rows of %q (line %d)", rows[i].Line, rows[i].GTIN, rows[i].Product, rows[first].Line)
			}
			productID, first = ref.Product.ID, i
		}
	}
	if o.Update {
		groupOf := map[string]int{} // product id → first row
		for i, ref := range resolved {
			if ref == nil {
				continue
			}
			if first, ok := groupOf[ref.Product.ID]; ok && rows[first].productKey() != rows[i].productKey() {
				return sum, fmt.Errorf("lines %d and %d: same product, different name, brand or category; make them equal", rows[first].Line, rows[i].Line)
			} else if !ok {
				groupOf[ref.Product.ID] = i
			}
		}
	}
	for _, key := range order {
		idx := groups[key]
		productID := ""
		for _, i := range idx {
			ref := resolved[i]
			if ref == nil {
				continue
			}
			if productID != "" && ref.Product.ID != productID {
				return sum, fmt.Errorf("line %d: %s belongs to another product than the other rows of %q", rows[i].Line, rows[i].GTIN, rows[i].Product)
			}
			refs[i] = ref
			productID = ref.Product.ID
			sum.Existing++
		}
		if o.Update {
			n, err := updateMasterData(ctx, c, cat, rows, refs, idx, o)
			if err != nil {
				return sum, err
			}
			sum.Updated += n
		}
		created := 0
		for _, i := range idx {
			if refs[i] != nil {
				continue
			}
			r := rows[i]
			newProduct := productID == ""
			if o.DryRun {
				productID = "dry-run"
			} else {
				ref, err := capture(ctx, c, cat, r, productID)
				if err != nil {
					return sum, fmt.Errorf("line %d (%s): %w", r.Line, r.GTIN, err)
				}
				refs[i] = ref
				productID = ref.Product.ID
			}
			if newProduct {
				sum.Products++
			}
			sum.Variants++
			created++
		}
		if created > 0 && o.Log != nil && !o.DryRun {
			fmt.Fprintf(o.Log, "catalogue: %s: %d variant(s) created\n", rows[idx[0]].Product, created)
		}
	}

	type item struct {
		VariantID string `json:"variantId"`
		SKU       string `json:"sku"`
		Shop      int    `json:"shop"`
		Storeroom int    `json:"storeroom"`
		UnitCost  *int   `json:"unitCost,omitempty"`
		MinStock  *int   `json:"minStock,omitempty"`
		Supplier  string `json:"supplier,omitempty"`
	}
	var items []item
	for i, r := range rows {
		if refs[i] == nil {
			continue // dry run: the variant does not exist yet
		}
		items = append(items, item{VariantID: refs[i].ID, SKU: refs[i].SKU, Shop: r.Shop, Storeroom: r.Store,
			UnitCost: r.UnitCost, MinStock: r.MinStock, Supplier: r.Supplier})
	}
	if o.DryRun {
		return sum, nil
	}
	for start := 0; start < len(items); start += stockBatch {
		batch := items[start:min(start+stockBatch, len(items))]
		var res struct {
			Imported []string `json:"imported"`
			Skipped  []string `json:"skipped"`
		}
		if err := c.Inventory(ctx, "/opening-stock", map[string]any{"reference": o.Reference, "items": batch}, &res); err != nil {
			return sum, err
		}
		sum.Imported += len(res.Imported)
		sum.Skipped += len(res.Skipped)
	}
	return sum, nil
}

// errNoTaxZone: the API does not see the channel's tax zone yet. It caches channels for
// about 30 s, so right after db:populate the zone shows up a little later.
var errNoTaxZone = errors.New("the default channel has no tax zone (run db:populate)")

// Waiting for the tax zone after db:populate: up to taxZoneTries looks, taxZonePause apart.
var (
	taxZoneTries = 13
	taxZonePause = 5 * time.Second
)

func waitForCatalogue(ctx context.Context, c *Client) (*catalogue, error) {
	for try := 1; ; try++ {
		cat, err := loadCatalogue(ctx, c)
		if !errors.Is(err, errNoTaxZone) || try == taxZoneTries {
			return cat, err
		}
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(taxZonePause):
		}
	}
}

func loadCatalogue(ctx context.Context, c *Client) (*catalogue, error) {
	var out struct {
		Facets struct {
			Items []struct {
				ID     string `json:"id"`
				Code   string `json:"code"`
				Values []struct {
					ID   string `json:"id"`
					Code string `json:"code"`
					Name string `json:"name"`
				} `json:"values"`
			} `json:"items"`
		} `json:"facets"`
		Channel struct {
			TaxZone *struct {
				ID string `json:"id"`
			} `json:"defaultTaxZone"`
		} `json:"activeChannel"`
		TaxRates struct {
			Items []struct {
				Value    float64 `json:"value"`
				Enabled  bool    `json:"enabled"`
				Category struct {
					ID string `json:"id"`
				} `json:"category"`
				Zone struct {
					ID string `json:"id"`
				} `json:"zone"`
				CustomerGroup *struct {
					ID string `json:"id"`
				} `json:"customerGroup"`
			} `json:"items"`
		} `json:"taxRates"`
	}
	if err := c.GQL(ctx, `{facets(options:{take:100}){items{id code values{id code name}}}
		taxRates(options:{take:100}){items{value enabled category{id} zone{id} customerGroup{id}}}
		activeChannel{defaultTaxZone{id}}}`, nil, &out); err != nil {
		return nil, err
	}
	if out.Channel.TaxZone == nil {
		return nil, errNoTaxZone
	}
	cat := &catalogue{facets: map[string]*facet{}, tax: map[string]string{}}
	for _, f := range out.Facets.Items {
		fc := &facet{id: f.ID, byCode: map[string]string{}, byName: map[string]string{}}
		for _, v := range f.Values {
			fc.byCode[v.Code] = v.ID
			fc.byName[strings.ToLower(v.Name)] = v.ID
		}
		cat.facets[f.Code] = fc
	}
	for _, code := range []string{"category", "age-group", "gender", "brand", "season"} {
		if cat.facets[code] == nil {
			return nil, fmt.Errorf("facet %q missing in the catalogue (run db:populate)", code)
		}
	}
	// Rates of the channel's tax zone for all customers decide the category of a VAT rate.
	for _, t := range out.TaxRates.Items {
		if !t.Enabled || t.CustomerGroup != nil || t.Zone.ID != out.Channel.TaxZone.ID {
			continue
		}
		for _, rate := range vatRates {
			want, _ := strconv.ParseFloat(rate, 64)
			if math.Abs(t.Value-want) >= 0.001 {
				continue
			}
			if other, dup := cat.tax[rate]; dup && other != t.Category.ID {
				return nil, fmt.Errorf("%s %% VAT belongs to several tax categories; keep one", rate)
			}
			cat.tax[rate] = t.Category.ID
		}
	}
	return cat, nil
}

func variantByGTIN(ctx context.Context, c *Client, gtin string) (*variantRef, error) {
	var out struct {
		Variant *variantRef `json:"variantByGtin"`
	}
	if err := c.GQL(ctx, `query($g:String!){variantByGtin(gtin:$g){id sku product{id}}}`, map[string]any{"g": gtin}, &out); err != nil {
		return nil, err
	}
	return out.Variant, nil
}

// capture creates one variant through the quick capture: a new product when productID is
// empty, else another variant of that product.
func capture(ctx context.Context, c *Client, cat *catalogue, r Row, productID string) (*variantRef, error) {
	input := map[string]any{
		"gtin":          r.GTIN,
		"price":         r.Price,
		"taxCategoryId": cat.tax[r.VAT],
	}
	if r.Size != "" {
		input["size"] = r.Size
	}
	if r.Color != "" {
		input["color"] = r.Color
	}
	if productID != "" {
		input["productId"] = productID
	} else {
		input["name"] = r.Product
		input["categoryId"] = cat.facets["category"].byCode[r.Category]
		var values []string
		for _, a := range []struct{ facet, code string }{{"age-group", r.AgeGroup}, {"gender", r.Gender}} {
			if a.code != "" {
				id, ok := cat.facets[a.facet].byCode[a.code]
				if !ok {
					return nil, fmt.Errorf("%s %q missing in the catalogue (run db:populate)", a.facet, a.code)
				}
				values = append(values, id)
			}
		}
		for _, a := range []struct{ facet, name string }{{"brand", r.Brand}, {"season", r.Season}} {
			if a.name == "" {
				continue
			}
			id, err := ensureValue(ctx, c, cat.facets[a.facet], a.name)
			if err != nil {
				return nil, fmt.Errorf("%s %q: %w", a.facet, a.name, err)
			}
			values = append(values, id)
		}
		input["facetValueIds"] = values
	}
	var out struct {
		Variant variantRef `json:"captureProduct"`
	}
	if err := c.GQL(ctx, `mutation($i:CaptureProductInput!){captureProduct(input:$i){id sku product{id}}}`,
		map[string]any{"i": input}, &out); err != nil {
		return nil, err
	}
	if out.Variant.ID == "" || out.Variant.Product.ID == "" {
		return nil, errors.New("quick capture returned no variant")
	}
	return &out.Variant, nil
}

// ensureValue finds a facet value by name or code and creates it when missing (brands and
// seasons grow with the catalogue).
func ensureValue(ctx context.Context, c *Client, f *facet, name string) (string, error) {
	code := Slug(name)
	if id, ok := f.byName[strings.ToLower(name)]; ok {
		return id, nil
	}
	if id, ok := f.byCode[code]; ok {
		return id, nil
	}
	if code == "" {
		return "", errors.New("needs letters or digits")
	}
	var out struct {
		Created []struct {
			ID string `json:"id"`
		} `json:"createFacetValues"`
	}
	if err := c.GQL(ctx, `mutation($f:ID!,$c:String!,$n:String!){createFacetValues(input:[{facetId:$f,code:$c,translations:[{languageCode:de,name:$n}]}]){id}}`,
		map[string]any{"f": f.id, "c": code, "n": name}, &out); err != nil {
		return "", err
	}
	if len(out.Created) != 1 {
		return "", errors.New("facet value not created")
	}
	f.byCode[code] = out.Created[0].ID
	f.byName[strings.ToLower(name)] = out.Created[0].ID
	return out.Created[0].ID, nil
}

var umlauts = strings.NewReplacer("ä", "ae", "ö", "oe", "ü", "ue", "ß", "ss", "é", "e", "è", "e", "ê", "e",
	"à", "a", "â", "a", "ç", "c", "ô", "o", "î", "i", "ï", "i", "ñ", "n", "å", "a", "ø", "o", "æ", "ae", "&", "-")

// Slug turns a name into a facet value code: "Hust&Claire" -> "hust-claire".
func Slug(name string) string {
	s := umlauts.Replace(strings.ToLower(name))
	var b strings.Builder
	dash := false
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			dash = false
		} else if !dash && b.Len() > 0 {
			b.WriteByte('-')
			dash = true
		}
	}
	return strings.TrimRight(b.String(), "-")
}
