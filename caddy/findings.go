package main

import (
	"regexp"

	"github.com/caddyserver/caddy/v2"
	"github.com/caddyserver/caddy/v2/modules/logging"
	"go.uber.org/zap/buffer"
	"go.uber.org/zap/zapcore"
)

func init() { caddy.RegisterModule(FindingsEncoder{}) }

// FindingsEncoder writes what the firewall found without the words of the visitor. The firewall
// quotes the part of the request it found something in: a password with a quotation mark in it is
// one. Kept are the rule, what the rule says of itself, whether the request was refused, and its
// number, by which the panel finds the visit.
type FindingsEncoder struct {
	logging.JSONEncoder
}

func (FindingsEncoder) CaddyModule() caddy.ModuleInfo {
	return caddy.ModuleInfo{
		ID:  "caddy.logging.encoders.atc_findings",
		New: func() caddy.Module { return new(FindingsEncoder) },
	}
}

func (e *FindingsEncoder) Provision(ctx caddy.Context) error { return e.JSONEncoder.Provision(ctx) }

func (e FindingsEncoder) Clone() zapcore.Encoder {
	return FindingsEncoder{logging.JSONEncoder{Encoder: e.JSONEncoder.Encoder.Clone()}}
}

func (e FindingsEncoder) EncodeEntry(entry zapcore.Entry, _ []zapcore.Field) (*buffer.Buffer, error) {
	entry.Message = withoutQuotes(entry.Message)
	entry.Stack = ""
	return e.JSONEncoder.Encoder.EncodeEntry(entry, nil)
}

var (
	// the first of each: the quoted request comes after them
	rule    = regexp.MustCompile(`\[id "\d{1,9}"\] \[rev "[^"]*"\] \[msg "[^"]*"\]`)
	refused = regexp.MustCompile(`^\[client "[^"]*"\] Coraza: Access denied`)
	// the last thing in the line, written by the firewall itself
	request = regexp.MustCompile(`\[unique_id "[\w-]{1,64}"\]$`)
)

func withoutQuotes(message string) string {
	found, number := rule.FindString(message), request.FindString(message)
	if found == "" || number == "" {
		return "a message of the firewall"
	}
	said := "Coraza: Warning."
	if refused.MatchString(message) {
		said = "Coraza: Access denied."
	}
	return said + " " + found + " " + number
}

var _ zapcore.Encoder = (*FindingsEncoder)(nil)
