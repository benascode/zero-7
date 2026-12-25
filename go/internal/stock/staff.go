package stock

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"
)

// minPassword is the shortest staff password, in characters.
const minPassword = 12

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
	case utf8.RuneCountInString(s.Password) < minPassword:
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

// staffID finds the staff user with the login name email (Vendure keeps it in lower case).
func staffID(ctx context.Context, c *Client, email string) (string, error) {
	email = normaliseEmail(email)
	var res struct {
		Administrators struct {
			Items []struct {
				ID    string `json:"id"`
				Email string `json:"emailAddress"`
			} `json:"items"`
		} `json:"administrators"`
	}
	if err := c.GQL(ctx, `query($e:String!){administrators(options:{filter:{emailAddress:{eq:$e}}}){items{id emailAddress}}}`,
		map[string]any{"e": email}, &res); err != nil {
		return "", err
	}
	for _, a := range res.Administrators.Items {
		if normaliseEmail(a.Email) == email {
			return a.ID, nil
		}
	}
	return "", fmt.Errorf("no staff user %s", email)
}

// normaliseEmail is the login name as Vendure keeps it; the same for the check of superadmin
// and the lookup, so no other spelling reaches it.
func normaliseEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// protectedStaff is the user of zero7ctl and of the installation: not changed by these commands.
const protectedStaff = "superadmin"

// SetStaffPassword gives a staff user a new password.
func SetStaffPassword(ctx context.Context, c *Client, email, password string) error {
	email = normaliseEmail(email)
	if email == protectedStaff {
		return errors.New("superadmin is the sign-in of zero7ctl: change its password in the dashboard (profile) and " +
			"set the same in the settings of the installation (SUPERADMIN_PASSWORD), or zero7ctl can no longer sign in")
	}
	if utf8.RuneCountInString(password) < minPassword {
		return errors.New("the password needs at least 12 characters")
	}
	id, err := staffID(ctx, c, email)
	if err != nil {
		return err
	}
	return c.GQL(ctx, `mutation($i:UpdateAdministratorInput!){updateAdministrator(input:$i){id}}`,
		map[string]any{"i": map[string]any{"id": id, "password": password}}, nil)
}

// RemoveStaff deletes a staff user (its sign-in; orders and receipts keep the name).
func RemoveStaff(ctx context.Context, c *Client, email string) error {
	email = normaliseEmail(email)
	if email == protectedStaff {
		return errors.New("superadmin cannot be removed")
	}
	id, err := staffID(ctx, c, email)
	if err != nil {
		return err
	}
	var res struct {
		Delete struct {
			Result  string `json:"result"`
			Message string `json:"message"`
		} `json:"deleteAdministrator"`
	}
	if err := c.GQL(ctx, `mutation($id:ID!){deleteAdministrator(id:$id){result message}}`, map[string]any{"id": id}, &res); err != nil {
		return err
	}
	if res.Delete.Result != "DELETED" {
		return fmt.Errorf("not removed: %s", res.Delete.Message)
	}
	return nil
}

// SetOwnPassword gives the signed-in staff user a new password (superadmin at a rotation).
func SetOwnPassword(ctx context.Context, c *Client, password string) error {
	if utf8.RuneCountInString(password) < minPassword {
		return errors.New("the password needs at least 12 characters")
	}
	return c.GQL(ctx, `mutation($i:UpdateActiveAdministratorInput!){updateActiveAdministrator(input:$i){id}}`,
		map[string]any{"i": map[string]any{"password": password}}, nil)
}
