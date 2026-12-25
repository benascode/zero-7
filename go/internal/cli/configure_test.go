package cli

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/benascode/zero-7/go/internal/deploy"
)

func fakeChecks(t *testing.T, smtpErr, stripeErr error) *[]string {
	t.Helper()
	var sent []string
	oldSMTP, oldStripe := testSMTP, checkStripe
	t.Cleanup(func() { testSMTP, checkStripe = oldSMTP, oldStripe })
	testSMTP = func(_ context.Context, host string, _ int, _, _, _, to string) error {
		sent = append(sent, host+" "+to)
		return smtpErr
	}
	checkStripe = func(context.Context, string) error { return stripeErr }
	return &sent
}

func TestConfigureMailTestsTheServerBeforeWriting(t *testing.T) {
	home := fakeRelease(t)
	fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	path := filepath.Join(home, "docker-compose", ".env")
	t.Setenv(smtpPasswordEnv, "mail-secret")
	fakeChecks(t, errors.New("535 auth failed"), nil)
	if _, errOut, code := run(t, "compose", "configure", "--mail", "--smtp-host", "smtp.example.ch",
		"--smtp-user", "shop"); code == 0 || !strings.Contains(errOut, "nothing changed") {
		t.Fatalf("failed test mail: %d %s", code, errOut)
	}
	if env, _ := deploy.ReadEnv(path); env["SMTP_HOST"] != "mailpit" {
		t.Fatalf("changed after a failed test: %q", env["SMTP_HOST"])
	}
	sent := fakeChecks(t, nil, nil)
	out, errOut, code := run(t, "compose", "configure", "--mail", "--smtp-host", "smtp.example.ch", "--smtp-user", "shop")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	env, err := deploy.ReadEnv(path)
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range map[string]string{"SMTP_HOST": "smtp.example.ch", "SMTP_PORT": "587", "SMTP_USER": "shop",
		"SMTP_PASSWORD": "mail-secret", "SMTP_TLS_CA_FILE": "", "EMAIL_DISABLED": "false"} {
		if env[k] != want {
			t.Errorf("%s = %q, want %q", k, env[k], want)
		}
	}
	if len(*sent) != 1 || (*sent)[0] != "smtp.example.ch shop@example.com" {
		t.Errorf("test mails %v", *sent)
	}
	if strings.Contains(out+errOut, "mail-secret") {
		t.Error("password printed")
	}
	if _, errOut, code := run(t, "compose", "configure", "--mail", "--mailpit"); code != 0 {
		t.Fatal(errOut)
	}
	if env, _ := deploy.ReadEnv(path); env["SMTP_HOST"] != "mailpit" || env["SMTP_TLS_CA_FILE"] != "/tls/ca.crt" {
		t.Errorf("mailpit: %v", env["SMTP_HOST"])
	}
}

func TestConfigureStripeRefusesWrongKeys(t *testing.T) {
	home := fakeRelease(t)
	fakeStream(t)
	if _, errOut, code := run(t, "compose", "init", "-y"); code != 0 {
		t.Fatal(errOut)
	}
	fakeChecks(t, nil, nil)
	for _, c := range []struct{ secret, publishable, webhook, why string }{
		{"pk_test_x", "pk_test_y", "", "must start with sk_test_"},
		{"sk_test_x", "pk_live_y", "", "same mode"},
		{"sk_test_x", "pk_test_y", "wrong", "whsec_"},
		{"sk_live_x", "pk_live_y", "whsec_z", "demo payment"},
	} {
		t.Setenv(stripeSecretEnv, c.secret)
		t.Setenv(stripeWebhookEnv, c.webhook)
		args := []string{"compose", "configure", "--stripe", "--stripe-publishable-key", c.publishable}
		if c.why == "demo payment" {
			args = append(args, "--keep-demo-payment")
		}
		if _, errOut, code := run(t, args...); code == 0 || !strings.Contains(errOut, c.why) {
			t.Errorf("%s: %d %s", c.why, code, errOut)
		}
	}
	t.Setenv(stripeSecretEnv, "sk_test_abc")
	t.Setenv(stripeWebhookEnv, "whsec_abc")
	if _, errOut, code := run(t, "compose", "configure", "--stripe", "--stripe-publishable-key", "pk_test_abc"); code != 0 {
		t.Fatal(errOut)
	}
	env, _ := deploy.ReadEnv(filepath.Join(home, "docker-compose", ".env"))
	if env["STRIPE_SECRET_KEY"] != "sk_test_abc" || env["PAYMENT_DEMO"] != "false" || env["STRIPE_WEBHOOK_SECRET"] != "whsec_abc" {
		t.Errorf("stripe settings %q %q", env["PAYMENT_DEMO"], env["STRIPE_PUBLISHABLE_KEY"])
	}
}
