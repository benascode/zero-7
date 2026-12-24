package stock

import (
	"context"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
)

// ExportOptions name the Vendure stock locations of the two inventory locations.
type ExportOptions struct {
	ShopLocation      string // e.g. "Laden"
	StoreroomLocation string // e.g. "Lager"
	Log               io.Writer
}

type exportVariant struct {
	ID           string `json:"id"`
	SKU          string `json:"sku"`
	PriceWithTax int    `json:"priceWithTax"`
	TaxApplied   struct {
		Value float64 `json:"value"`
	} `json:"taxRateApplied"`
	CustomFields struct {
		GTIN         *string `json:"gtin"`
		PurchaseCost *int    `json:"purchasePriceAverage"`
		MinStock     *int    `json:"minStock"`
	} `json:"customFields"`
	StockLevels []struct {
		StockLocationID string `json:"stockLocationId"`
		OnHand          int    `json:"stockOnHand"`
		Allocated       int    `json:"stockAllocated"`
	} `json:"stockLevels"`
	Options []struct {
		Name  string `json:"name"`
		Group struct {
			Code string `json:"code"`
		} `json:"group"`
	} `json:"options"`
	Product struct {
		Name        string `json:"name"`
		FacetValues []struct {
			Code  string `json:"code"`
			Name  string `json:"name"`
			Facet struct {
				Code string `json:"code"`
			} `json:"facet"`
		} `json:"facetValues"`
	} `json:"product"`
}

const exportPage = 100

// Export reads the catalogue and the stock of the commerce core as stock-file rows: the
// cutover of an installation from before the inventory service (ADR-0008). Run it before
// anything is sold on the new version. Stock still reserved for open orders is left out
// (the inventory service books sales when an order is placed); variants without a valid
// GTIN are skipped with a warning.
func Export(ctx context.Context, c *Client, o ExportOptions) ([]Row, error) {
	var locs struct {
		List struct {
			Items []struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"items"`
		} `json:"stockLocations"`
	}
	if err := c.GQL(ctx, `{stockLocations(options:{take:100}){items{id name}}}`, nil, &locs); err != nil {
		return nil, err
	}
	shopID, storeID := "", ""
	for _, l := range locs.List.Items {
		switch l.Name {
		case o.ShopLocation:
			shopID = l.ID
		case o.StoreroomLocation:
			storeID = l.ID
		}
	}
	if shopID == "" || storeID == "" {
		return nil, fmt.Errorf("stock locations %q and %q not found", o.ShopLocation, o.StoreroomLocation)
	}

	warn := func(format string, a ...any) {
		if o.Log != nil {
			fmt.Fprintf(o.Log, "warning: "+format+"\n", a...)
		}
	}
	var rows []Row
	for skip := 0; ; skip += exportPage {
		var page struct {
			List struct {
				Total int             `json:"totalItems"`
				Items []exportVariant `json:"items"`
			} `json:"productVariants"`
		}
		err := c.GQL(ctx, `query($s:Int!,$t:Int!){productVariants(options:{skip:$s,take:$t,sort:{id:ASC}}){totalItems items{
			id sku priceWithTax taxRateApplied{value}
			customFields{gtin purchasePriceAverage minStock}
			stockLevels{stockLocationId stockOnHand stockAllocated}
			options{name group{code}}
			product{name facetValues{code name facet{code}}}}}}`,
			map[string]any{"s": skip, "t": exportPage}, &page)
		if err != nil {
			return nil, err
		}
		for _, v := range page.List.Items {
			if row, ok := exportRow(v, shopID, storeID, warn); ok {
				rows = append(rows, row)
			}
		}
		if len(page.List.Items) < exportPage || skip+exportPage >= page.List.Total {
			break
		}
	}
	return rows, nil
}

func exportRow(v exportVariant, shopID, storeID string, warn func(string, ...any)) (Row, bool) {
	// Only the barcode field: the import finds variants by it, never by the SKU.
	gtin := ""
	if v.CustomFields.GTIN != nil {
		gtin = *v.CustomFields.GTIN
	}
	if !ValidGTIN(gtin) {
		warn("variant %s (%s): no valid GTIN, skipped", v.ID, v.SKU)
		return Row{}, false
	}
	vat := ""
	for _, rate := range vatRates {
		if want, _ := strconv.ParseFloat(rate, 64); v.TaxApplied.Value > want-0.001 && v.TaxApplied.Value < want+0.001 {
			vat = rate
		}
	}
	if vat == "" {
		warn("variant %s (%s): VAT %.1f %% unknown, skipped", v.ID, gtin, v.TaxApplied.Value)
		return Row{}, false
	}
	row := Row{GTIN: gtin, Product: v.Product.Name, Price: v.PriceWithTax, VAT: vat,
		UnitCost: v.CustomFields.PurchaseCost, MinStock: v.CustomFields.MinStock}
	for _, fv := range v.Product.FacetValues {
		switch fv.Facet.Code {
		case "category":
			row.Category = fv.Code
		case "age-group":
			row.AgeGroup = fv.Code
		case "gender":
			row.Gender = fv.Code
		case "brand":
			row.Brand = fv.Name
		case "season":
			row.Season = fv.Name
		}
	}
	if !slices.Contains(categories, row.Category) {
		warn("variant %s (%s): no category, skipped", v.ID, gtin)
		return Row{}, false
	}
	for _, opt := range v.Options {
		// Like the quick capture: "size" (quick capture) or "<product>-size" (dashboard).
		switch code := opt.Group.Code; {
		case code == "size" || strings.HasSuffix(code, "-size"):
			row.Size = opt.Name
		case code == "color" || strings.HasSuffix(code, "-color"):
			row.Color = opt.Name
		}
	}
	for _, l := range v.StockLevels {
		free := l.OnHand - l.Allocated
		if free < 0 {
			warn("variant %s (%s): %d more reserved than in stock at location %s, exported as 0", v.ID, gtin, -free, l.StockLocationID)
			free = 0
		}
		switch l.StockLocationID {
		case shopID:
			row.Shop = free
		case storeID:
			row.Store = free
		default:
			if free > 0 {
				warn("variant %s (%s): %d at another stock location left out", v.ID, gtin, free)
			}
		}
	}
	return row, true
}
