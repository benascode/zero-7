package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
)

// ShopChannel is the code of the online shop's channel (ADR-0007).
const ShopChannel = "shop"

// Release assigns the products of the given variants (SKU = GTIN) to the shop channel, so the
// online shop shows them (ADR-0007: release). Variants that do not exist are an error;
// released products stay released. Returns the number of products.
func Release(ctx context.Context, c *Client, skus []string) (int, error) {
	skus = slices.Compact(slices.Sorted(slices.Values(skus)))
	if len(skus) == 0 {
		return 0, nil
	}
	var ch struct {
		Channels struct {
			Items []struct {
				ID   string `json:"id"`
				Code string `json:"code"`
			} `json:"items"`
		} `json:"channels"`
	}
	if err := c.GQL(ctx, `{channels(options:{take:100}){items{id code}}}`, nil, &ch); err != nil {
		return 0, fmt.Errorf("channels: %w", err)
	}
	i := slices.IndexFunc(ch.Channels.Items, func(x struct {
		ID   string `json:"id"`
		Code string `json:"code"`
	}) bool {
		return x.Code == ShopChannel
	})
	if i < 0 {
		return 0, errors.New("no shop channel (base data missing: run populate first)")
	}
	shop := ch.Channels.Items[i].ID

	var products []string
	seen := map[string]bool{}
	found := map[string]bool{}
	for chunk := range slices.Chunk(skus, 100) {
		var out struct {
			ProductVariants struct {
				Items []struct {
					SKU       string `json:"sku"`
					ProductID string `json:"productId"`
				} `json:"items"`
			} `json:"productVariants"`
		}
		if err := c.GQL(ctx, `query($s:[String!],$n:Int){productVariants(options:{filter:{sku:{in:$s}},take:$n}){items{sku productId}}}`,
			map[string]any{"s": chunk, "n": len(chunk)}, &out); err != nil {
			return 0, fmt.Errorf("variants: %w", err)
		}
		for _, v := range out.ProductVariants.Items {
			found[v.SKU] = true
			if !seen[v.ProductID] {
				seen[v.ProductID] = true
				products = append(products, v.ProductID)
			}
		}
	}
	if len(found) < len(skus) {
		return 0, fmt.Errorf("%d of %d variants not found (import them first)", len(skus)-len(found), len(skus))
	}
	for chunk := range slices.Chunk(products, 100) {
		if err := c.GQL(ctx, `mutation($c:ID!,$p:[ID!]!){assignProductsToChannel(input:{channelId:$c,productIds:$p}){id}}`,
			map[string]any{"c": shop, "p": chunk}, nil); err != nil {
			return 0, fmt.Errorf("release: %w", err)
		}
	}
	return len(products), nil
}
