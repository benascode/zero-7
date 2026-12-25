package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
)

// StaffRoles are the roles populate creates for the staff of a store.
var StaffRoles = []string{"verkauf", "lager", "filialleitung"}

// Staff is a new staff user: the e-mail address is the login name.
type Staff struct {
	FirstName, LastName, Email, Role, Password string
}

// Check validates the fields before anything is sent.
func (s Staff) Check() error {
	switch {
	case strings.TrimSpace(s.FirstName) == "" || strings.TrimSpace(s.LastName) == "":
		return errors.New("first and last name are required")
	case !strings.Contains(s.Email, "@") || strings.ContainsAny(s.Email, " \t\n"):
		return fmt.Errorf("e-mail %q is not an address", s.Email)
	case !slices.Contains(StaffRoles, s.Role):
		return fmt.Errorf("role %q is not one of %s", s.Role, strings.Join(StaffRoles, ", "))
	case len(s.Password) < 12:
		return errors.New("the password needs at least 12 characters")
	}
	return nil
}

// AddStaff creates a staff user (administrator) with one of the store roles.
func AddStaff(ctx context.Context, c *Client, s Staff) error {
	if err := s.Check(); err != nil {
		return err
	}
	var roles struct {
		Roles struct {
			Items []struct {
				ID   string `json:"id"`
				Code string `json:"code"`
			} `json:"items"`
		} `json:"roles"`
	}
	if err := c.GQL(ctx, `query($c:String!){roles(options:{filter:{code:{eq:$c}}}){items{id code}}}`,
		map[string]any{"c": s.Role}, &roles); err != nil {
		return err
	}
	roleID := ""
	for _, r := range roles.Roles.Items {
		if r.Code == s.Role {
			roleID = r.ID
		}
	}
	if roleID == "" {
		return fmt.Errorf("role %s not found: load the base data first (seed)", s.Role)
	}
	var existing struct {
		Administrators struct {
			TotalItems int `json:"totalItems"`
		} `json:"administrators"`
	}
	if err := c.GQL(ctx, `query($e:String!){administrators(options:{filter:{emailAddress:{eq:$e}}}){totalItems}}`,
		map[string]any{"e": s.Email}, &existing); err != nil {
		return err
	}
	if existing.Administrators.TotalItems > 0 {
		return fmt.Errorf("a staff user %s exists already", s.Email)
	}
	return c.GQL(ctx, `mutation($i:CreateAdministratorInput!){createAdministrator(input:$i){id}}`,
		map[string]any{"i": map[string]any{"firstName": strings.TrimSpace(s.FirstName), "lastName": strings.TrimSpace(s.LastName),
			"emailAddress": s.Email, "password": s.Password, "roleIds": []string{roleID}}}, nil)
}
