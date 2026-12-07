//go:build !windows

package store

// FilePerms keeps the secret only readable by its owner (mode 0600 files in a 0700 directory). The Windows build seals it with DPAPI instead.
type FilePerms struct{}

func (FilePerms) Protect(plain []byte) ([]byte, error)  { return append([]byte(nil), plain...), nil }
func (FilePerms) Unprotect(data []byte) ([]byte, error) { return append([]byte(nil), data...), nil }

// DefaultProtector is the platform's protector.
func DefaultProtector() Protector { return FilePerms{} }
