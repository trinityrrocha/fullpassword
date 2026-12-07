//go:build windows

package store

import (
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

// DPAPI seals with the machine key (CRYPTPROTECT_LOCAL_MACHINE): the service account and administrators of this computer can open it,
// a copy of the file on another computer cannot. A cloned VM keeps working, which the server detects through the sequence number.
type DPAPI struct{}

func blob(b []byte) windows.DataBlob {
	if len(b) == 0 {
		return windows.DataBlob{}
	}
	return windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
}

func (DPAPI) Protect(plain []byte) ([]byte, error) {
	in := blob(plain)
	var out windows.DataBlob
	if err := windows.CryptProtectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN|windows.CRYPTPROTECT_LOCAL_MACHINE, &out); err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}

func (DPAPI) Unprotect(sealed []byte) ([]byte, error) {
	if len(sealed) == 0 {
		return nil, errors.New("empty sealed data")
	}
	in := blob(sealed)
	var out windows.DataBlob
	if err := windows.CryptUnprotectData(&in, nil, nil, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out); err != nil {
		return nil, err
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}

// DefaultProtector is the platform's protector.
func DefaultProtector() Protector { return DPAPI{} }
