package stock

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestMoneyAndCodes(t *testing.T) {
	for in, want := range map[string]int{"24.90": 2490, "24.9": 2490, "0.05": 5, "1290": 129000} {
		if got, err := ParseCHF(in); err != nil || got != want {
			t.Errorf("ParseCHF(%q) = %d, %v; want %d", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "24,90", "-1", "1.234", "abc"} {
		if _, err := ParseCHF(bad); err == nil {
			t.Errorf("ParseCHF(%q) accepted", bad)
		}
	}
	if FormatCHF(2490) != "24.90" || FormatCHF(5) != "0.05" {
		t.Error("FormatCHF")
	}
	if !ValidGTIN("4006381333931") || !ValidGTIN("2900000000018") || ValidGTIN("4006381333932") || ValidGTIN("40063813339a1") {
		t.Error("ValidGTIN")
	}
	if Slug("Hust&Claire") != "hust-claire" || Slug("Däumling") != "daeumling" || Slug("HW 2026") != "hw-2026" {
		t.Errorf("Slug: %q %q", Slug("Hust&Claire"), Slug("Däumling"))
	}
}

func TestSampleIsValid(t *testing.T) {
	rows, err := SampleRows()
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) < 50 {
		t.Fatalf("sample has %d rows", len(rows))
	}
	var buf bytes.Buffer
	if err := Write(&buf, rows); err != nil {
		t.Fatal(err)
	}
	again, err := Read(&buf)
	if err != nil {
		t.Fatal(err)
	}
	flat := func(r Row) string {
		r.Line = 0
		deref := func(p *int) string {
			if p == nil {
				return "-"
			}
			return fmt.Sprint(*p)
		}
		cost, minStock := deref(r.UnitCost), deref(r.MinStock)
		r.UnitCost, r.MinStock = nil, nil
		return fmt.Sprintf("%+v %s %s", r, cost, minStock)
	}
	for i := range rows {
		if flat(rows[i]) != flat(again[i]) {
			t.Fatalf("row %d changed in a round trip: %s / %s", i, flat(rows[i]), flat(again[i]))
		}
	}
}

func TestReadReportsAllErrors(t *testing.T) {
	in := "gtin,product,category,price_chf,size,vat,shop\n" +
		"2900000000018,Jacke,kids,99.00,104,8.1,1\n" +
		"2900000000018,Jacke,kids,99.00,110,8.1,1\n" + // gtin twice
		"2900000000025,Jacke,kids,99.00,,8.1,1\n" + // no size unlike the first row
		"123,Hose,pets,0,,7.7,-1\n" // bad code, category, price, vat, quantity
	_, err := Read(strings.NewReader(in))
	if err == nil {
		t.Fatal("accepted")
	}
	for _, want := range []string{"line 3: gtin 2900000000018 already on line 2", "line 4: size and color", "line 5: gtin \"123\"",
		"category \"pets\"", "price_chf \"0\"", "vat \"7.7\"", "shop \"-1\""} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("missing %q in:\n%v", want, err)
		}
	}
	if _, err := Read(strings.NewReader("gtin,product,category,price_chf\n290000000001812,Jacke,kids,9.90\n290000000001812,Jacke,kids,9.90\n")); err == nil || !strings.Contains(err.Error(), "gtin") {
		t.Errorf("15-digit code: %v", err)
	}
	if _, err := Read(strings.NewReader("gtin,product\n")); err == nil || !strings.Contains(err.Error(), `"category" missing`) {
		t.Errorf("missing column: %v", err)
	}
	if _, err := Read(strings.NewReader("gtin,product,category,price_chf,colour\n")); err == nil || !strings.Contains(err.Error(), "unknown column") {
		t.Errorf("unknown column: %v", err)
	}
}

// fakeStack answers the Admin API operations and the opening-stock endpoint of the import.
type fakeStack struct {
	mu        sync.Mutex
	noZone    int                   // the next looks at the catalogue see no tax zone (channel cache after populate)
	variants  map[string]variantRef // by gtin
	booked    map[string]bool       // variant ids with stock bookings
	captures  []map[string]any
	facetVals []string
	nextID    int
	// Master data per variant id for the update: product name and facet values, price per channel token.
	names    map[string]string
	facets   map[string][]string
	prices   map[string]map[string]int
	tax      map[string]string
	channels map[string][]string
	updates  []string
	released []string
}

func newFake() *fakeStack {
	return &fakeStack{variants: map[string]variantRef{}, booked: map[string]bool{}, nextID: 100,
		names: map[string]string{}, facets: map[string][]string{}, prices: map[string]map[string]int{},
		tax: map[string]string{}, channels: map[string][]string{}}
}

func (f *fakeStack) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	body, _ := io.ReadAll(r.Body)
	if r.URL.Path != "/admin-api" && r.Header.Get("Authorization") != "Bearer tok" {
		http.Error(w, `{"message":"Forbidden"}`, http.StatusForbidden)
		return
	}
	switch r.URL.Path {
	case "/inventory/opening-stock":
		var in struct {
			Reference string `json:"reference"`
			Items     []struct {
				VariantID string `json:"variantId"`
			} `json:"items"`
		}
		_ = json.Unmarshal(body, &in)
		out := map[string][]string{"imported": {}, "skipped": {}}
		for _, it := range in.Items {
			if f.booked[it.VariantID] {
				out["skipped"] = append(out["skipped"], it.VariantID)
			} else {
				f.booked[it.VariantID] = true
				out["imported"] = append(out["imported"], it.VariantID)
			}
		}
		_ = json.NewEncoder(w).Encode(out)
		return
	case "/admin-api":
	default:
		http.NotFound(w, r)
		return
	}
	var req struct {
		Query     string         `json:"query"`
		Variables map[string]any `json:"variables"`
	}
	_ = json.Unmarshal(body, &req)
	reply := func(data any) { _ = json.NewEncoder(w).Encode(map[string]any{"data": data}) }
	q := req.Query
	switch {
	case strings.Contains(q, "login("):
		if req.Variables["p"] != "secret" {
			reply(map[string]any{"login": map[string]any{"__typename": "InvalidCredentialsError", "message": "wrong"}})
			return
		}
		w.Header().Set("vendure-auth-token", "tok")
		reply(map[string]any{"login": map[string]any{"__typename": "CurrentUser"}})
		return
	case r.Header.Get("Authorization") != "Bearer tok":
		_ = json.NewEncoder(w).Encode(map[string]any{"errors": []any{map[string]any{"message": "not signed in"}}})
	case strings.Contains(q, "logout"):
		reply(map[string]any{"logout": map[string]any{"success": true}})
	case strings.Contains(q, "facets("):
		vals := func(codes ...string) []any {
			var out []any
			for _, c := range codes {
				out = append(out, map[string]any{"id": "fv-" + c, "code": c, "name": c})
			}
			return out
		}
		reply(map[string]any{
			"facets": map[string]any{"items": []any{
				map[string]any{"id": "f-cat", "code": "category", "values": vals("baby", "kids", "shoes", "toys", "strollers")},
				map[string]any{"id": "f-age", "code": "age-group", "values": vals("a0", "a1", "a4", "a8", "a12")},
				map[string]any{"id": "f-gender", "code": "gender", "values": vals("girls", "boys", "unisex")},
				map[string]any{"id": "f-brand", "code": "brand", "values": vals("wheat")},
				map[string]any{"id": "f-season", "code": "season", "values": []any{}},
			}},
			"activeChannel": map[string]any{"defaultTaxZone": f.zone()},
			"taxRates": map[string]any{"items": []any{
				map[string]any{"value": 8.1, "enabled": true, "category": map[string]any{"id": "tc-1"}, "zone": map[string]any{"id": "z-1"}},
				map[string]any{"value": 2.6, "enabled": true, "category": map[string]any{"id": "tc-2"}, "zone": map[string]any{"id": "z-1"}},
				map[string]any{"value": 0, "enabled": true, "category": map[string]any{"id": "tc-3"}, "zone": map[string]any{"id": "z-1"}},
				// Another zone and a customer-group rate must not decide the category.
				map[string]any{"value": 8.1, "enabled": true, "category": map[string]any{"id": "tc-x"}, "zone": map[string]any{"id": "z-2"}},
				map[string]any{"value": 2.6, "enabled": true, "category": map[string]any{"id": "tc-y"}, "zone": map[string]any{"id": "z-1"}, "customerGroup": map[string]any{"id": "g"}},
			}},
		})
	case strings.Contains(q, "variantByGtin"):
		if v, ok := f.variants[req.Variables["g"].(string)]; ok {
			reply(map[string]any{"variantByGtin": v})
		} else {
			reply(map[string]any{"variantByGtin": nil})
		}
	case strings.Contains(q, "createFacetValues"):
		f.facetVals = append(f.facetVals, req.Variables["c"].(string))
		reply(map[string]any{"createFacetValues": []any{map[string]any{"id": "fv-new-" + req.Variables["c"].(string)}}})
	case strings.Contains(q, "productVariant(id:"):
		id := req.Variables["id"].(string)
		token := r.Header.Get("vendure-token")
		if token == "" {
			token = "default"
		}
		var fvs []any
		for _, fv := range f.facets[id] {
			code, _, _ := strings.Cut(strings.TrimPrefix(fv, "fv-"), ":")
			facet := map[string]string{"kids": "category", "toys": "category", "a4": "age-group", "a8": "age-group", "wheat": "brand", "sale": "promo"}[code]
			fvs = append(fvs, map[string]any{"id": fv, "facet": map[string]any{"code": facet}})
		}
		var chans []any
		for _, c := range f.channels[id] {
			chans = append(chans, map[string]any{"token": c, "pricesIncludeTax": true})
		}
		reply(map[string]any{"productVariant": map[string]any{"id": id, "priceWithTax": f.prices[id][token],
			"taxCategory": map[string]any{"id": f.tax[id]}, "channels": chans,
			"options": []any{map[string]any{"name": "104", "group": map[string]any{"code": "jacke-size"}}},
			"product": map[string]any{"id": "p-" + id, "name": f.names[id], "facetValues": fvs}}})
	case strings.Contains(q, "updateProduct("):
		in := req.Variables["i"].(map[string]any)
		f.updates = append(f.updates, fmt.Sprintf("product %v %v", in["translations"], in["facetValueIds"]))
		reply(map[string]any{"updateProduct": map[string]any{"id": in["id"]}})
	case strings.Contains(q, "updateProductVariants"):
		in := req.Variables["i"].([]any)[0].(map[string]any)
		f.updates = append(f.updates, fmt.Sprintf("price %s %v %v", r.Header.Get("vendure-token"), in["price"], in["taxCategoryId"]))
		reply(map[string]any{"updateProductVariants": []any{map[string]any{"id": in["id"]}}})
	case strings.Contains(q, "captureProduct"):
		in := req.Variables["i"].(map[string]any)
		f.captures = append(f.captures, in)
		f.nextID++
		product, _ := in["productId"].(string)
		if product == "" {
			product = fmt.Sprintf("p-%d", f.nextID)
		}
		v := variantRef{ID: fmt.Sprint(f.nextID), SKU: in["gtin"].(string)}
		v.Product.ID = product
		f.variants[v.SKU] = v
		reply(map[string]any{"captureProduct": v})
	case strings.Contains(q, "channels(options"):
		reply(map[string]any{"channels": map[string]any{"items": []any{
			map[string]any{"id": "1", "code": "__default_channel__"}, map[string]any{"id": "2", "code": "shop"}}}})
	case strings.Contains(q, "productVariants(options"):
		var items []any
		for _, s := range req.Variables["s"].([]any) {
			if v, ok := f.variants[s.(string)]; ok {
				items = append(items, map[string]any{"sku": v.SKU, "productId": v.Product.ID})
			}
		}
		reply(map[string]any{"productVariants": map[string]any{"items": items}})
	case strings.Contains(q, "assignProductsToChannel"):
		if req.Variables["c"] != "2" {
			http.Error(w, "wrong channel", http.StatusBadRequest)
			return
		}
		for _, p := range req.Variables["p"].([]any) {
			f.released = append(f.released, p.(string))
		}
		reply(map[string]any{"assignProductsToChannel": []any{}})
	default:
		http.Error(w, "unexpected query: "+q, http.StatusBadRequest)
	}
}

func testClient(t *testing.T, f *fakeStack) *Client {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	c := &Client{APIURL: srv.URL, HTTP: srv.Client()}
	if err := c.Login(context.Background(), "superadmin", "wrong"); err == nil {
		t.Fatal("wrong password accepted")
	}
	if err := c.Login(context.Background(), "superadmin", "secret"); err != nil {
		t.Fatal(err)
	}
	return c
}

func TestImportCreatesOnceAndBooksOnce(t *testing.T) {
	f := newFake()
	c := testClient(t, f)
	rows, err := Read(strings.NewReader("gtin,product,category,brand,age_group,season,size,price_chf,vat,shop,storeroom,unit_cost_chf\n" +
		"2900000000018,Winterjacke,kids,Wheat,a4,HW 2026,104,129.90,8.1,1,2,55.00\n" +
		"2900000000025,Winterjacke,kids,Wheat,a4,HW 2026,110,129.90,8.1,0,3,55.00\n" +
		"2900000000032,Wimmelbuch,toys,Coppenrath Spiegelburg,,,,19.90,2.6,2,0,\n"))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	dry, err := Import(ctx, c, rows, ImportOptions{Reference: "opening-stock", DryRun: true})
	if err != nil || dry != (Summary{Products: 2, Variants: 3}) || len(f.captures) != 0 {
		t.Fatalf("dry run: %+v %v, %d captures", dry, err, len(f.captures))
	}

	sum, err := Import(ctx, c, rows, ImportOptions{Reference: "opening-stock"})
	if err != nil {
		t.Fatal(err)
	}
	if sum != (Summary{Products: 2, Variants: 3, Imported: 3}) {
		t.Fatalf("first import: %+v", sum)
	}
	first := f.captures[0]
	if first["name"] != "Winterjacke" || first["categoryId"] != "fv-kids" || first["taxCategoryId"] != "tc-1" || first["price"] != float64(12990) {
		t.Errorf("new product capture: %v", first)
	}
	if fv := fmt.Sprint(first["facetValueIds"]); fv != "[fv-a4 fv-wheat fv-new-hw-2026]" {
		t.Errorf("facet values: %s", fv)
	}
	if f.captures[1]["productId"] != "p-101" || f.captures[1]["size"] != "110" || f.captures[1]["name"] != nil {
		t.Errorf("second variant must join the product: %v", f.captures[1])
	}
	if f.captures[2]["taxCategoryId"] != "tc-2" {
		t.Errorf("reduced VAT: %v", f.captures[2])
	}
	if fmt.Sprint(f.facetVals) != "[hw-2026 coppenrath-spiegelburg]" {
		t.Errorf("created facet values: %v", f.facetVals)
	}

	again, err := Import(ctx, c, rows, ImportOptions{Reference: "opening-stock"})
	if err != nil || again != (Summary{Existing: 3, Skipped: 3}) || len(f.captures) != 3 {
		t.Fatalf("repeat: %+v %v, %d captures", again, err, len(f.captures))
	}
	c.Logout(ctx)
}

func TestExportRows(t *testing.T) {
	gtin := "2900000000018"
	cost, minStock := 5500, 2
	v := exportVariant{ID: "7", SKU: gtin, PriceWithTax: 12990}
	v.TaxApplied.Value = 8.1
	v.CustomFields.GTIN = &gtin
	v.CustomFields.PurchaseCost = &cost
	v.CustomFields.MinStock = &minStock
	v.StockLevels = append(v.StockLevels,
		struct {
			StockLocationID string `json:"stockLocationId"`
			OnHand          int    `json:"stockOnHand"`
			Allocated       int    `json:"stockAllocated"`
		}{"1", 3, 1},
		struct {
			StockLocationID string `json:"stockLocationId"`
			OnHand          int    `json:"stockOnHand"`
			Allocated       int    `json:"stockAllocated"`
		}{"2", 1, 2})
	v.Product.Name = "Winterjacke"
	for _, fv := range [][3]string{{"category", "kids", "Kinder"}, {"brand", "wheat", "Wheat"}, {"age-group", "a4", ""}} {
		v.Product.FacetValues = append(v.Product.FacetValues, struct {
			Code  string `json:"code"`
			Name  string `json:"name"`
			Facet struct {
				Code string `json:"code"`
			} `json:"facet"`
		}{Code: fv[1], Name: fv[2], Facet: struct {
			Code string `json:"code"`
		}{fv[0]}})
	}
	var warnings []string
	row, ok := exportRow(v, "1", "2", func(f string, a ...any) { warnings = append(warnings, fmt.Sprintf(f, a...)) })
	if !ok || row.Shop != 2 || row.Store != 0 || row.Brand != "Wheat" || row.Category != "kids" || row.AgeGroup != "a4" ||
		row.VAT != "8.1" || *row.UnitCost != 5500 || *row.MinStock != 2 {
		t.Fatalf("row: %+v ok=%v", row, ok)
	}
	if len(warnings) != 1 || !strings.Contains(warnings[0], "more reserved than in stock") {
		t.Errorf("warnings: %v", warnings)
	}
	v.Options = append(v.Options, struct {
		Name  string `json:"name"`
		Group struct {
			Code string `json:"code"`
		} `json:"group"`
	}{Name: "110", Group: struct {
		Code string `json:"code"`
	}{"winterjacke-size"}})
	if row, _ := exportRow(v, "1", "2", func(string, ...any) {}); row.Size != "110" {
		t.Errorf("dashboard size group not recognised: %+v", row)
	}
	// A numeric SKU is no barcode: the import would not find the variant by it.
	v.SKU, v.CustomFields.GTIN = "4006381333931", nil
	if _, ok := exportRow(v, "1", "2", func(string, ...any) {}); ok {
		t.Error("variant without GTIN exported")
	}
}

func TestImportRejectsRowsOfDifferentProducts(t *testing.T) {
	f := newFake()
	a := variantRef{ID: "1", SKU: "2900000000018"}
	a.Product.ID = "p-a"
	b := variantRef{ID: "2", SKU: "2900000000025"}
	b.Product.ID = "p-b"
	f.variants[a.SKU], f.variants[b.SKU] = a, b
	c := testClient(t, f)
	rows, err := Read(strings.NewReader("gtin,product,category,size,price_chf\n" +
		"2900000000018,Jacke,kids,104,99.00\n2900000000025,Jacke,kids,110,99.00\n2900000000032,Jacke,kids,116,99.00\n"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Import(context.Background(), c, rows, ImportOptions{Reference: "x", DryRun: true}); err == nil ||
		!strings.Contains(err.Error(), "another product") {
		t.Fatalf("ambiguous group accepted: %v", err)
	}
	if len(f.captures) != 0 {
		t.Error("created variants for an ambiguous group")
	}
}

func TestCheckURL(t *testing.T) {
	for _, ok := range []string{"https://api.example.ch", "http://localhost:3000", "http://api.localhost", "http://127.0.0.1:8080"} {
		if err := CheckURL(ok); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{"http://api.example.ch", "https://api.example.ch/admin-api", "https://u:p@api.example.ch", "ftp://x"} {
		if CheckURL(bad) == nil {
			t.Errorf("%s accepted", bad)
		}
	}
}

func TestImportUpdatesMasterDataOfExistingVariants(t *testing.T) {
	f := newFake()
	c := testClient(t, f)
	ctx := context.Background()
	v := variantRef{ID: "7", SKU: "2900000000018"}
	v.Product.ID = "p-7"
	f.variants[v.SKU] = v
	f.names["7"] = "Jacke"
	f.facets["7"] = []string{"fv-kids", "fv-a4", "fv-sale"} // fv-sale: a facet the file does not manage
	f.prices["7"] = map[string]int{"default": 9990, "shop": 9990}
	f.tax["7"] = "tc-1"
	f.channels["7"] = []string{"default", "shop"}
	rows, err := Read(strings.NewReader("gtin,product,category,brand,age_group,size,price_chf,vat\n" +
		"2900000000018,Winterjacke,kids,Wheat,a4,110,129.90,8.1\n"))
	if err != nil {
		t.Fatal(err)
	}
	var log strings.Builder
	dry, err := Import(ctx, c, rows, ImportOptions{Reference: "r", DryRun: true, Update: true, Log: &log})
	if err != nil || dry.Updated != 1 || len(f.updates) != 0 {
		t.Fatalf("dry run: %+v %v %v", dry, err, f.updates)
	}
	sum, err := Import(ctx, c, rows, ImportOptions{Reference: "r", Update: true, Log: &log})
	if err != nil || sum.Updated != 1 || sum.Existing != 1 {
		t.Fatalf("update: %+v %v", sum, err)
	}
	want := []string{
		"product [map[languageCode:de name:Winterjacke]] [fv-sale fv-kids fv-a4 fv-wheat]",
		"price default 12990 tc-1",
		"price shop 12990 tc-1",
	}
	if fmt.Sprint(f.updates) != fmt.Sprint(want) {
		t.Fatalf("updates:\n%v\nwant\n%v", f.updates, want)
	}
	if !strings.Contains(log.String(), `size is "104" in the catalogue, "110" in the file: not changed`) {
		t.Errorf("size difference not reported: %s", log.String())
	}
	// In line with the file: nothing to do.
	f.updates = nil
	f.names["7"] = "Winterjacke"
	f.facets["7"] = []string{"fv-sale", "fv-kids", "fv-a4", "fv-wheat"}
	f.prices["7"] = map[string]int{"default": 12990, "shop": 12990}
	if sum, err := Import(ctx, c, rows, ImportOptions{Reference: "r", Update: true}); err != nil || sum.Updated != 0 || len(f.updates) != 0 {
		t.Fatalf("unchanged: %+v %v %v", sum, err, f.updates)
	}
	// Two age groups, the file names one of them (export writes one): both stay.
	f.facets["7"] = []string{"fv-sale", "fv-kids", "fv-a4", "fv-a8", "fv-wheat"}
	if sum, err := Import(ctx, c, rows, ImportOptions{Reference: "r", Update: true}); err != nil || sum.Updated != 0 || len(f.updates) != 0 {
		t.Fatalf("second age group dropped: %+v %v %v", sum, err, f.updates)
	}
	// Two sizes of one product with different names: refused before anything is written.
	w := variantRef{ID: "8", SKU: "2900000000025"}
	w.Product.ID = "p-7"
	f.variants[w.SKU] = w
	two, err := Read(strings.NewReader("gtin,product,category,price_chf\n" +
		"2900000000018,Winterjacke,kids,129.90\n2900000000025,Jacke,kids,129.90\n"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Import(ctx, c, two, ImportOptions{Reference: "r", Update: true}); err == nil ||
		!strings.Contains(err.Error(), "same product") || len(f.updates) != 0 {
		t.Fatalf("conflicting rows accepted: %v %v", err, f.updates)
	}
	delete(f.variants, w.SKU)
	// Without --update the master data is left alone.
	f.names["7"] = "Alt"
	if _, err := Import(ctx, c, rows, ImportOptions{Reference: "r"}); err != nil || len(f.updates) != 0 {
		t.Fatalf("updated without Update: %v %v", err, f.updates)
	}
}

// The gateways limit requests per client address: the client keeps the interval.
func TestClientPacesRequests(t *testing.T) {
	var mu sync.Mutex
	var seen []time.Time
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		seen = append(seen, time.Now())
		mu.Unlock()
		_, _ = w.Write([]byte(`{"data":{}}`))
	}))
	defer srv.Close()
	c := &Client{APIURL: srv.URL, HTTP: srv.Client(), Interval: 40 * time.Millisecond}
	for range 4 {
		if err := c.GQL(context.Background(), "{ x }", nil, nil); err != nil {
			t.Fatal(err)
		}
	}
	mu.Lock()
	at := slices.Clone(seen)
	mu.Unlock()
	for i := 1; i < len(at); i++ {
		if d := at[i].Sub(at[i-1]); d < 35*time.Millisecond {
			t.Errorf("request %d after %v, want at least 40ms", i, d)
		}
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	c.Interval = time.Hour
	if err := c.GQL(ctx, "{ x }", nil, nil); err == nil {
		t.Error("want error from a cancelled context while waiting")
	}
}

func (f *fakeStack) zone() any {
	if f.noZone > 0 {
		f.noZone--
		return nil
	}
	return map[string]any{"id": "z-1"}
}

func TestImportWaitsForTheTaxZone(t *testing.T) {
	tries, pause := taxZoneTries, taxZonePause
	t.Cleanup(func() { taxZoneTries, taxZonePause = tries, pause })
	taxZoneTries, taxZonePause = 3, time.Millisecond
	rows, err := Read(strings.NewReader("gtin,product,category,brand,age_group,season,size,price_chf,vat,shop,storeroom,unit_cost_chf\n" +
		"2900000000032,Wimmelbuch,toys,Coppenrath Spiegelburg,,,,19.90,2.6,2,0,\n"))
	if err != nil {
		t.Fatal(err)
	}
	f := newFake()
	f.noZone = 2
	if _, err := Import(context.Background(), testClient(t, f), rows, ImportOptions{Reference: "o", DryRun: true}); err != nil {
		t.Fatalf("zone seen on the third look: %v", err)
	}
	f.noZone = 3
	if _, err := Import(context.Background(), testClient(t, f), rows, ImportOptions{Reference: "o", DryRun: true}); !errors.Is(err, errNoTaxZone) {
		t.Fatalf("want errNoTaxZone after all looks, got %v", err)
	}
}

func TestReleaseAssignsEachProductOnce(t *testing.T) {
	f := newFake()
	c := testClient(t, f)
	for i, sku := range []string{"2900000000018", "2900000000025", "2900000000049"} {
		v := variantRef{ID: fmt.Sprint(i), SKU: sku}
		v.Product.ID = map[bool]string{true: "p-a", false: "p-b"}[i < 2]
		f.variants[sku] = v
	}
	n, err := Release(context.Background(), c, []string{"2900000000018", "2900000000025", "2900000000049", "2900000000018"})
	if err != nil {
		t.Fatal(err)
	}
	if n != 2 || strings.Join(f.released, ",") != "p-a,p-b" {
		t.Fatalf("released %d: %v", n, f.released)
	}
	if _, err := Release(context.Background(), c, []string{"2900000000018", "2900000000056"}); err == nil ||
		!strings.Contains(err.Error(), "1 of 2 variants not found") {
		t.Fatalf("missing variant: %v", err)
	}
}
