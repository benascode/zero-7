package stock

import (
	"context"
	"fmt"
	"slices"
	"strings"
)

// managedFacets are the product facets the stock file describes; other facet values of a
// product (set in the dashboard) are kept on an update.
var managedFacets = []string{"category", "age-group", "gender", "brand", "season"}

type variantDetails struct {
	ID          string `json:"id"`
	Price       int    `json:"priceWithTax"` // the file holds prices including VAT
	TaxCategory struct {
		ID string `json:"id"`
	} `json:"taxCategory"`
	Options []struct {
		Name  string `json:"name"`
		Group struct {
			Code string `json:"code"`
		} `json:"group"`
	} `json:"options"`
	Channels []struct {
		Token            string `json:"token"`
		PricesIncludeTax bool   `json:"pricesIncludeTax"`
	} `json:"channels"`
	Product struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		FacetValues []struct {
			ID    string `json:"id"`
			Facet struct {
				Code string `json:"code"`
			} `json:"facet"`
		} `json:"facetValues"`
	} `json:"product"`
}

const variantDetailsQuery = `query($id:ID!){productVariant(id:$id){id priceWithTax taxCategory{id} options{name group{code}}
	channels{token pricesIncludeTax} product{id name facetValues{id facet{code}}}}}`

// updateMasterData brings name, facets, price and VAT of existing variants in line with the
// file (rows of one product: the first row's product data). Size and colour of an existing
// variant are not changed (they belong to its identity); a difference is reported. It returns
// the number of variants (with their product) that were or, in a dry run, would be changed.
func updateMasterData(ctx context.Context, c *Client, cat *catalogue, rows []Row, refs []*variantRef, idx []int, o ImportOptions) (int, error) {
	changed := 0
	productDone := false
	for _, i := range idx {
		if refs[i] == nil {
			continue
		}
		r := rows[i]
		var out struct {
			Variant *variantDetails `json:"productVariant"`
		}
		if err := c.GQL(ctx, variantDetailsQuery, map[string]any{"id": refs[i].ID}, &out); err != nil {
			return changed, fmt.Errorf("line %d: %w", r.Line, err)
		}
		v := out.Variant
		if v == nil {
			return changed, fmt.Errorf("line %d: variant %s not found", r.Line, refs[i].ID)
		}
		var what []string
		if !productDone {
			productDone = true
			p, err := productChanges(ctx, c, cat, r, v, o.DryRun)
			if err != nil {
				return changed, fmt.Errorf("line %d: %w", r.Line, err)
			}
			if len(p) > 1 {
				if _, ok := p["translations"]; ok {
					what = append(what, "name")
				}
				if _, ok := p["facetValueIds"]; ok {
					what = append(what, "facets")
				}
				if !o.DryRun {
					if err := c.GQL(ctx, `mutation($i:UpdateProductInput!){updateProduct(input:$i){id}}`, map[string]any{"i": p}, nil); err != nil {
						return changed, fmt.Errorf("line %d: update product: %w", r.Line, err)
					}
				}
			}
		}
		for _, want := range []struct{ group, value string }{{"size", r.Size}, {"color", r.Color}} {
			if got := optionOf(v, want.group); want.value != "" && got != "" && !strings.EqualFold(got, want.value) && o.Log != nil {
				fmt.Fprintf(o.Log, "line %d: %s is %q in the catalogue, %q in the file: not changed (dashboard)\n", r.Line, want.group, got, want.value)
			}
		}
		// Prices are per channel: the default channel and the shop channel once released.
		for _, ch := range v.Channels {
			if !ch.PricesIncludeTax {
				// The update input sets the stored list price; it is gross only in such channels.
				return changed, fmt.Errorf("line %d: a channel of the variant stores prices without VAT; update its prices in the dashboard", r.Line)
			}
			var priced struct {
				Variant *variantDetails `json:"productVariant"`
			}
			if err := c.GQLChannel(ctx, ch.Token, variantDetailsQuery, map[string]any{"id": v.ID}, &priced); err != nil {
				return changed, fmt.Errorf("line %d: %w", r.Line, err)
			}
			if priced.Variant == nil || (priced.Variant.Price == r.Price && priced.Variant.TaxCategory.ID == cat.tax[r.VAT]) {
				continue
			}
			what = append(what, "price/VAT")
			if o.DryRun {
				continue
			}
			if err := c.GQLChannel(ctx, ch.Token, `mutation($i:[UpdateProductVariantInput!]!){updateProductVariants(input:$i){id}}`,
				map[string]any{"i": []map[string]any{{"id": v.ID, "price": r.Price, "taxCategoryId": cat.tax[r.VAT]}}}, nil); err != nil {
				return changed, fmt.Errorf("line %d: update price: %w", r.Line, err)
			}
		}
		if len(what) > 0 {
			changed++
			if o.Log != nil {
				fmt.Fprintf(o.Log, "line %d (%s): %s\n", r.Line, r.GTIN, strings.Join(slices.Compact(what), ", "))
			}
		}
	}
	return changed, nil
}

// productChanges returns the UpdateProductInput for name and managed facets; only the id
// when nothing differs.
func productChanges(ctx context.Context, c *Client, cat *catalogue, r Row, v *variantDetails, dryRun bool) (map[string]any, error) {
	input := map[string]any{"id": v.Product.ID}
	if v.Product.Name != r.Product {
		input["translations"] = []map[string]any{{"languageCode": "de", "name": r.Product}}
	}
	want := []string{cat.facets["category"].byCode[r.Category]}
	for _, a := range []struct{ facet, code string }{{"age-group", r.AgeGroup}, {"gender", r.Gender}} {
		if a.code == "" {
			continue
		}
		id, ok := cat.facets[a.facet].byCode[a.code]
		if !ok {
			return nil, fmt.Errorf("%s %q missing in the catalogue (run db:populate)", a.facet, a.code)
		}
		want = append(want, id)
	}
	missing := false
	for _, a := range []struct{ facet, name string }{{"brand", r.Brand}, {"season", r.Season}} {
		if a.name == "" {
			continue
		}
		f := cat.facets[a.facet]
		if id, ok := f.byName[strings.ToLower(a.name)]; ok {
			want = append(want, id)
		} else if id, ok := f.byCode[Slug(a.name)]; ok {
			want = append(want, id)
		} else if dryRun {
			missing = true // would be created
		} else {
			id, err := ensureValue(ctx, c, f, a.name)
			if err != nil {
				return nil, fmt.Errorf("%s %q: %w", a.facet, a.name, err)
			}
			want = append(want, id)
		}
	}
	// The file holds one value per facet: a product with several (two age groups) keeps
	// the others as long as the file's value is one of them, so export → update is lossless.
	matched := map[string]bool{}
	for _, fv := range v.Product.FacetValues {
		if slices.Contains(managedFacets, fv.Facet.Code) && slices.Contains(want, fv.ID) {
			matched[fv.Facet.Code] = true
		}
	}
	for _, fv := range v.Product.FacetValues {
		if matched[fv.Facet.Code] && !slices.Contains(want, fv.ID) {
			want = append(want, fv.ID)
		}
	}
	var have, keep []string
	for _, fv := range v.Product.FacetValues {
		if slices.Contains(managedFacets, fv.Facet.Code) {
			have = append(have, fv.ID)
		} else {
			keep = append(keep, fv.ID)
		}
	}
	slices.Sort(have)
	sorted := slices.Clone(want)
	slices.Sort(sorted)
	if missing || !slices.Equal(have, slices.Compact(sorted)) {
		input["facetValueIds"] = append(keep, want...)
	}
	return input, nil
}

func optionOf(v *variantDetails, group string) string {
	for _, o := range v.Options {
		if o.Group.Code == group || strings.HasSuffix(o.Group.Code, "-"+group) {
			return o.Name
		}
	}
	return ""
}
