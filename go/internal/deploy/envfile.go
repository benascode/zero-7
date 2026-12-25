package deploy

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// GeneratedSecrets are the settings of the compose stack that zero7ctl compose init fills
// with random values.
var GeneratedSecrets = []string{
	"POSTGRES_ADMIN_PASSWORD", "DB_PASSWORD", "COOKIE_SECRET", "SUPERADMIN_PASSWORD",
	"S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
	"INVENTORY_DB_PASSWORD", "NOTIFICATION_DB_PASSWORD", "POS_DB_PASSWORD",
	"NATS_COMMERCE_PASSWORD", "NATS_INVENTORY_PASSWORD", "NATS_NOTIFICATION_PASSWORD", "NATS_POS_PASSWORD",
}

// Secret returns n random bytes as URL-safe base64 that starts with a letter: nats-server
// parses values substituted from the environment, and one starting with a digit or "-" is
// read as a number.
func Secret(n int) (string, error) {
	if n < 32 || n > 1024 {
		return "", fmt.Errorf("secret length must be between 32 and 1024 bytes")
	}
	b := make([]byte, n)
	for {
		if _, err := rand.Read(b); err != nil {
			return "", err
		}
		s := base64.RawURLEncoding.EncodeToString(b)
		if c := s[0]; c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' {
			return s, nil
		}
	}
}

var (
	envLine = regexp.MustCompile(`^([A-Z][A-Z0-9_]*)=(.*)$`)
	// Values written without quotes; anything else is single-quoted (literal for Compose).
	plainValue = regexp.MustCompile(`^[A-Za-z0-9_.,:/@+=-]*$`)
)

// envValue encodes a value for a Compose .env file.
func envValue(v string) (string, error) {
	if strings.ContainsAny(v, "'\n\r") {
		return "", errors.New("single quotes and line breaks are not allowed")
	}
	if plainValue.MatchString(v) {
		return v, nil
	}
	return "'" + v + "'", nil
}

// FillEnv returns template (a .env.example) with the given values set. Every key must be
// in the template, so a renamed setting fails here instead of being left out.
func FillEnv(template []byte, values map[string]string) ([]byte, error) {
	var out bytes.Buffer
	seen := map[string]bool{}
	sc := bufio.NewScanner(bytes.NewReader(template))
	for sc.Scan() {
		line := sc.Text()
		if m := envLine.FindStringSubmatch(line); m != nil {
			if v, ok := values[m[1]]; ok {
				enc, err := envValue(v)
				if err != nil {
					return nil, fmt.Errorf("%s: %w", m[1], err)
				}
				line = m[1] + "=" + enc
				seen[m[1]] = true
			}
		}
		out.WriteString(line)
		out.WriteByte('\n')
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	for k := range values {
		if !seen[k] {
			return nil, fmt.Errorf("setting %s is not in the template", k)
		}
	}
	return out.Bytes(), nil
}

// ReadEnv reads the settings of a .env file (KEY=value lines; quotes removed).
func ReadEnv(path string) (map[string]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	env := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(data))
	for sc.Scan() {
		m := envLine.FindStringSubmatch(strings.TrimSpace(sc.Text()))
		if m == nil {
			continue
		}
		v := strings.TrimSpace(m[2])
		if len(v) >= 2 && (v[0] == '\'' || v[0] == '"') && v[len(v)-1] == v[0] {
			v = v[1 : len(v)-1]
		} else if i := strings.Index(v, " #"); i >= 0 {
			v = strings.TrimSpace(v[:i]) // inline comment
		}
		env[m[1]] = v
	}
	return env, sc.Err()
}

// WriteEnv writes a new settings file, private to its owner. It never replaces one.
func WriteEnv(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil { //nolint:gosec // G301: the secrets file itself is 0600
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	_, werr := f.Write(data)
	// Synced: the caller may publish state (e.g. of a rotation) that relies on this file.
	if err := errors.Join(werr, f.Sync(), f.Close()); err != nil {
		_ = os.Remove(path)
		return err
	}
	return nil
}

// CheckEnvValue reports whether a value can be written to a settings file.
func CheckEnvValue(value string) error {
	_, err := envValue(value)
	return err
}

// EnvLine is one line KEY=value of a settings file, quoted as ReadEnv reads it back.
func EnvLine(key, value string) (string, error) {
	enc, err := envValue(value)
	if err != nil {
		return "", fmt.Errorf("%s: %w", key, err)
	}
	return key + "=" + enc + "\n", nil
}

// SetEnvValue sets one setting in an existing settings file (atomically, mode 0600).
func SetEnvValue(path, key, value string) error {
	enc, err := envValue(value)
	if err != nil {
		return fmt.Errorf("%s: %w", key, err)
	}
	if st, err := os.Lstat(path); err != nil {
		return err
	} else if !st.Mode().IsRegular() {
		return fmt.Errorf("settings file %s is not a regular file (a link?): edit it by hand", path)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	lines := strings.SplitAfter(string(data), "\n")
	found := false
	for i, l := range lines {
		if m := envLine.FindStringSubmatch(strings.TrimRight(l, "\r\n")); m != nil && m[1] == key {
			lines[i] = key + "=" + enc + "\n"
			found = true
		}
	}
	if !found {
		if n := len(lines); n > 0 && lines[n-1] != "" && !strings.HasSuffix(lines[n-1], "\n") {
			lines[n-1] += "\n"
		}
		lines = append(lines, key+"="+enc+"\n")
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".env.*")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(tmp.Name()) }()
	_, werr := tmp.WriteString(strings.Join(lines, ""))
	if err := errors.Join(werr, tmp.Chmod(0o600), tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
