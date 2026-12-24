package stock

import (
	"bytes"
	_ "embed"
)

// sampleCSV is a fictional opening stock for demos and test installations: real brands
// of the store's assortment, invented articles, quantities and purchase prices.
//
//go:embed sample/opening-stock.csv
var sampleCSV []byte

// SampleRows returns the rows of the embedded sample stock.
func SampleRows() ([]Row, error) {
	return Read(bytes.NewReader(sampleCSV))
}
