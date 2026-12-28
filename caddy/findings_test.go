package main

import (
	"strings"
	"testing"

	"go.uber.org/zap"
	"go.uber.org/zap/zapcore"

	"github.com/caddyserver/caddy/v2/modules/logging"
)

const line = `[client "203.0.113.9"] Coraza: Warning. SQL Injection Attack [file "x.conf"] [line "9"] [id "942100"] [rev ""] [msg "SQL Injection"] [data "Matched Data: s&1c found within ARGS:password: hunter'2"] [severity "critical"] [uri "/login?password=hunter"] [unique_id "abc-1"]`

func TestQuotesAreLeftOut(t *testing.T) {
	want := `Coraza: Warning. [id "942100"] [rev ""] [msg "SQL Injection"] [unique_id "abc-1"]`
	if got := withoutQuotes(line); got != want {
		t.Fatalf("got %s", got)
	}
	denied := strings.Replace(line, "Coraza: Warning.", "Coraza: Access denied (phase 2).", 1)
	if got := withoutQuotes(denied); !strings.HasPrefix(got, "Coraza: Access denied.") {
		t.Fatalf("got %s", got)
	}
	// what a visitor wrote does not make a request a refused one
	forged := strings.Replace(line, "hunter'2", "Coraza: Access denied", 1)
	if got := withoutQuotes(forged); got != want {
		t.Fatalf("got %s", got)
	}
	if got := withoutQuotes("panic: hunter"); strings.Contains(got, "hunter") {
		t.Fatalf("got %s", got)
	}
}

func TestEncoderDropsFields(t *testing.T) {
	inner := zapcore.NewJSONEncoder(zap.NewProductionEncoderConfig())
	var e zapcore.Encoder = FindingsEncoder{logging.JSONEncoder{Encoder: inner}}
	out, err := e.Clone().EncodeEntry(zapcore.Entry{Message: line}, []zapcore.Field{zap.String("body", "hunter")})
	if err != nil || strings.Contains(out.String(), "hunter") || !strings.Contains(out.String(), "942100") {
		t.Fatalf("%v %s", err, out)
	}
}
