package store

import (
	"errors"
	"strings"
)

// NormalizeInstallCode reads a one-use installation code the way the server does: upper case, no dashes or spaces, O as 0 and I/L as 1.
// It returns the code in the XXXX-XXXX-XXXX form, or false when it is not a code (12 symbols of Crockford base32).
func NormalizeInstallCode(value string) (string, bool) {
	if len(value) > 40 {
		return "", false
	}
	var b strings.Builder
	for _, r := range strings.ToUpper(value) {
		switch {
		case r == '-' || r == ' ' || r == '\t':
			continue
		case r == 'O':
			r = '0'
		case r == 'I' || r == 'L':
			r = '1'
		}
		if !strings.ContainsRune("0123456789ABCDEFGHJKMNPQRSTVWXYZ", r) {
			return "", false
		}
		b.WriteRune(r)
	}
	c := b.String()
	if len(c) != 12 {
		return "", false
	}
	return c[0:4] + "-" + c[4:8] + "-" + c[8:12], true
}

// ParseInstallCode splits the string the panel shows ("pw.example.com/ABCD-EFGH-JKMN") into the server address and the one-use code, so
// the person installing types ONE thing. The server part is validated like any server address.
func ParseInstallCode(value string, allowHTTPLoopback bool) (server, code string, err error) {
	v := strings.TrimSpace(value)
	i := strings.LastIndex(v, "/")
	if v == "" || len(v) > 300 || i <= 0 || i == len(v)-1 {
		return "", "", errors.New("código de instalação inválido: use o formato servidor/XXXX-XXXX-XXXX, como o painel mostra")
	}
	host, raw := v[:i], v[i+1:]
	if !strings.Contains(host, "://") {
		host = "https://" + host
	}
	u, err := ValidServerURL(host, allowHTTPLoopback)
	if err != nil {
		return "", "", errors.New("o endereço do servidor dentro do código é inválido: " + err.Error())
	}
	c, ok := NormalizeInstallCode(raw)
	if !ok {
		return "", "", errors.New("a parte final do código de instalação é inválida: são 12 letras e números (XXXX-XXXX-XXXX)")
	}
	return u.String(), c, nil
}
