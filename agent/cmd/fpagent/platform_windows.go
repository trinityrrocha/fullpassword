//go:build windows

package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"

	"github.com/trinityrrocha/fullpassword/agent/internal/logfile"
	"github.com/trinityrrocha/fullpassword/agent/internal/store"
)

const (
	serviceName    = "FullPasswordAgent"
	serviceDisplay = "FullPassword Monitor Agent"
	serviceDesc    = "Envia presença e telemetria ao servidor FullPassword por HTTPS. Não abre portas e não executa comandos do servidor."
)

func defaultStateDir() string {
	base := os.Getenv("ProgramData")
	if base == "" {
		base = `C:\ProgramData`
	}
	return filepath.Join(base, "FullPassword", "Agent")
}

func installDir() string {
	base := os.Getenv("ProgramFiles")
	if base == "" {
		base = `C:\Program Files`
	}
	return filepath.Join(base, "FullPassword", "Agent")
}

// aclArgs uses well-known SIDs, never account names: "Administrators" does not exist on a Windows in another language
// (it is "Administradores" in Portuguese), and icacls fails with error 1332.
func aclArgs(dir string) []string {
	return []string{dir, "/inheritance:r", "/grant:r",
		"*S-1-5-18:(OI)(CI)F",     // SYSTEM
		"*S-1-5-32-544:(OI)(CI)F", // Administrators
		"*S-1-5-19:(OI)(CI)M"}     // LOCAL SERVICE
}

// restrictACL leaves the state folder to SYSTEM and Administrators (full) and to the service account (modify), nobody else.
func restrictACL(dir string) error {
	out, err := exec.Command("icacls", aclArgs(dir)...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("restricting %s: %v: %s", dir, err, out)
	}
	return nil
}

func copyFile(src, dst string) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	return os.WriteFile(dst, data, 0o755)
}

// hasSavedServer tells whether an earlier installation left a configuration with a server address in the state folder.
func hasSavedServer(stateDir string) bool {
	st, err := openStore(stateDir)
	if err != nil {
		return false
	}
	cfg, err := st.LoadConfig()
	return err == nil && cfg.ServerURL != ""
}

func cmdInstall(args []string, stdout io.Writer) (err error) {
	fset := flag.NewFlagSet("install", flag.ContinueOnError)
	var c commonFlags
	c.register(fset)
	if err := fset.Parse(args); err != nil {
		return err
	}
	if err := c.resolveCode(); err != nil {
		return err
	}
	// With -code (the MSI) a refusal by the server is final: nothing may stay installed, so the person can simply run it again with a new code.
	strict := c.code != ""
	hadState := hasSavedServer(c.stateDir)
	if c.server == "" {
		// Upgrade by the MSI: the service was removed without -purge, so the saved configuration still names the server.
		if !hasSavedServer(c.stateDir) {
			return errors.New("informe -server com o endereço do servidor (não há configuração anterior neste computador)")
		}
	} else if _, err := store.ValidServerURL(c.server, c.allowHTTPLoopback); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("sem acesso ao gerenciador de serviços (execute como administrador): %w", err)
	}
	defer m.Disconnect()
	if s, err := m.OpenService(serviceName); err == nil {
		s.Close()
		return errors.New("o serviço já está instalado; use 'uninstall' antes")
	}
	exe := filepath.Join(installDir(), "fpagent.exe")
	// With -code (the MSI) ANY failure from here on leaves nothing behind: the program folder, a half-created service and a state folder this
	// run created are all removed, so the person can run the installer again as if nothing had happened.
	var created *mgr.Service
	if strict {
		defer func() {
			if err == nil {
				return
			}
			if created != nil {
				rollbackInstall(created, c.stateDir, !hadState)
				created.Close()
				return
			}
			_ = os.RemoveAll(installDir())
			if !hadState {
				_ = os.RemoveAll(c.stateDir)
			}
		}()
	}
	if err := copyFile(self, exe); err != nil {
		return fmt.Errorf("copiando o programa para %s: %w", installDir(), err)
	}
	st, err := openStore(c.stateDir)
	if err != nil {
		return err
	}
	if err := restrictACL(c.stateDir); err != nil {
		return err
	}
	if _, err := prepare(st, c); err != nil {
		return err
	}
	s, err := m.CreateService(serviceName, exe, mgr.Config{
		DisplayName: serviceDisplay, Description: serviceDesc, StartType: mgr.StartAutomatic, DelayedAutoStart: true,
		ServiceStartName: `NT AUTHORITY\LocalService`,
	}, "service", "-state-dir", c.stateDir)
	if err != nil {
		return fmt.Errorf("criando o serviço: %w", err)
	}
	created = s
	// The handle must stay open until the clean-up above has used it (deferred calls run last-in first); on success, or without -code, close it here.
	defer func() {
		if !(strict && err != nil) {
			s.Close()
		}
	}()
	// If the service dies, Windows brings it back: 10 s, 30 s, then every minute; the failure counter resets after a day.
	_ = s.SetRecoveryActions([]mgr.RecoveryAction{
		{Type: mgr.ServiceRestart, Delay: 10 * time.Second}, {Type: mgr.ServiceRestart, Delay: 30 * time.Second}, {Type: mgr.ServiceRestart, Delay: time.Minute},
	}, 86400)
	if err := s.Start(); err != nil {
		return fmt.Errorf("serviço criado, mas não iniciou: %w", err)
	}
	fmt.Fprintf(stdout, "Serviço %q instalado e iniciado. Verificando o registro no servidor…\n", serviceName)
	if reportEnrollment(st, c.stateDir, stdout, 45*time.Second) == enrollRefused && strict {
		return errors.New("o servidor recusou o código de instalação (inválido, expirado ou já usado). Gere outro em Monitoramento > Agentes > Adicionar agente. Nada foi instalado")
	}
	return nil
}

// rollbackInstall removes what this install created: the service and the program folder, and the state folder when it did not exist before.
func rollbackInstall(s *mgr.Service, stateDir string, purgeState bool) {
	if status, err := s.Query(); err == nil && status.State != svc.Stopped {
		_, _ = s.Control(svc.Stop)
		for i := 0; i < 30; i++ {
			if st, err := s.Query(); err != nil || st.State == svc.Stopped {
				break
			}
			time.Sleep(time.Second)
		}
	}
	_ = s.Delete()
	removeAllRetry(installDir())
	if purgeState {
		removeAllRetry(stateDir)
	}
}

// removeAllRetry deletes a folder, retrying for a few seconds: a program that has only just stopped can still hold its file for a moment.
func removeAllRetry(dir string) {
	for i := 0; i < 20; i++ {
		if err := os.RemoveAll(dir); err == nil {
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
}

type enrollOutcome int

const (
	enrollWaiting enrollOutcome = iota // no answer yet (server unreachable, or still approving): the service keeps trying
	enrollAccepted
	enrollRefused // the server said no on purpose
)

// reportEnrollment waits for the server to ACCEPT this computer (a heartbeat answered after the install began) and says plainly what
// happened. Having an identity on disk proves nothing: an identity kept from an earlier installation exists even when the server
// has forgotten it, which is exactly the case this check must not paper over.
func reportEnrollment(st *store.Store, stateDir string, stdout io.Writer, wait time.Duration) enrollOutcome {
	began := time.Now().Add(-2 * time.Second)
	deadline := time.Now().Add(wait)
	for time.Now().Before(deadline) {
		state, err := st.LoadState()
		if err == nil && state.Revoked {
			fmt.Fprintln(stdout, "Este equipamento foi REVOGADO no painel e não se comunica mais. Para instalar de novo, remova a identidade antiga e use um link novo:")
			fmt.Fprintln(stdout, "  .\\fpagent.exe uninstall -purge")
			return enrollAccepted
		}
		if err == nil && state.EnrollError != "" {
			fmt.Fprintln(stdout, "O servidor RECUSOU o cadastro deste equipamento: o código ou convite é inválido, expirou ou já foi usado (ou a janela de inscrição está fechada).")
			return enrollRefused
		}
		if err == nil && state.ServerState != "" {
			if at, perr := time.Parse(time.RFC3339, state.LastHeartbeat); perr == nil && at.After(began) {
				id, _ := st.LoadIdentity()
				switch state.ServerState {
				case "approved":
					fmt.Fprintf(stdout, "Registrado e APROVADO no servidor (agente %s). Ele aparece em Monitoramento > Agentes.\n", id.AgentID)
				case "suspended":
					fmt.Fprintf(stdout, "O servidor reconhece este equipamento (agente %s), mas ele está SUSPENSO no painel.\n", id.AgentID)
				default:
					fmt.Fprintf(stdout, "Registrado no servidor (agente %s). Ele aparece em Monitoramento > Agentes, em Aguardando aprovação.\n", id.AgentID)
				}
				return enrollAccepted
			}
		}
		time.Sleep(2 * time.Second)
	}
	fmt.Fprintln(stdout, "O serviço está instalado, mas o servidor ainda NÃO aceitou este equipamento. Ele continua tentando, com espera crescente de até 5 minutos.")
	fmt.Fprintln(stdout, "Últimas linhas do log:")
	for _, line := range tailLines(logPath(stateDir), 8) {
		fmt.Fprintln(stdout, "  "+line)
	}
	fmt.Fprintf(stdout, "Log completo: %s\n", logPath(stateDir))
	fmt.Fprintln(stdout, "Se o equipamento foi removido do painel antes, o agente tenta se registrar de novo sozinho com o link informado; se isso não resolver, rode uninstall -purge e instale com um link novo.")
	return enrollWaiting
}

func tailLines(path string, n int) []string {
	data, err := os.ReadFile(path)
	if err != nil {
		return []string{"(sem log: " + err.Error() + ")"}
	}
	lines := strings.Split(strings.TrimRight(string(data), "\r\n"), "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return lines
}

// pauseIfDoubleClicked keeps the window open when the program was started by a double click (its console has no other process),
// so the instructions can be read instead of flashing and disappearing.
func pauseIfDoubleClicked(stdout io.Writer) {
	proc := syscall.NewLazyDLL("kernel32.dll").NewProc("GetConsoleProcessList")
	var pids [4]uint32
	n, _, _ := proc.Call(uintptr(unsafe.Pointer(&pids[0])), uintptr(len(pids)))
	if n != 1 {
		return
	}
	fmt.Fprintln(stdout, "\nEste arquivo é o programa do agente, não o instalador. Para instalar, use o instalador (MSI): no painel do FullPassword, em Monitoramento > Agentes, clique em Baixar instalador, execute o MSI e informe o código gerado em Adicionar agente.")
	fmt.Fprint(stdout, "Pressione Enter para fechar…")
	_, _ = fmt.Fscanln(os.Stdin)
}

func cmdUninstall(args []string, stdout io.Writer) error {
	fset := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	purge := fset.Bool("purge", false, "apaga também identidade, configuração e logs")
	dir := fset.String("state-dir", defaultStateDir(), "pasta de identidade, estado e logs")
	if err := fset.Parse(args); err != nil {
		return err
	}
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("sem acesso ao gerenciador de serviços (execute como administrador): %w", err)
	}
	defer m.Disconnect()
	s, err := m.OpenService(serviceName)
	if err != nil {
		return errors.New("o serviço não está instalado")
	}
	defer s.Close()
	if status, err := s.Query(); err == nil && status.State != svc.Stopped {
		_, _ = s.Control(svc.Stop)
		for i := 0; i < 30; i++ {
			if st, err := s.Query(); err != nil || st.State == svc.Stopped {
				break
			}
			time.Sleep(time.Second)
		}
	}
	if err := s.Delete(); err != nil {
		return fmt.Errorf("removendo o serviço: %w", err)
	}
	removeAllRetry(installDir())
	if *purge {
		removeAllRetry(*dir)
		if _, err := os.Stat(*dir); err == nil {
			return fmt.Errorf("não foi possível apagar %s (arquivo em uso?)", *dir)
		}
		fmt.Fprintln(stdout, "Serviço removido; identidade, configuração e logs apagados.")
	} else {
		fmt.Fprintf(stdout, "Serviço removido. A identidade foi mantida em %s (use -purge para apagar).\n", *dir)
	}
	return nil
}

func cmdControl(action string, stdout io.Writer) error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("sem acesso ao gerenciador de serviços (execute como administrador): %w", err)
	}
	defer m.Disconnect()
	s, err := m.OpenService(serviceName)
	if err != nil {
		return errors.New("o serviço não está instalado")
	}
	defer s.Close()
	if action == "start" {
		err = s.Start()
	} else {
		_, err = s.Control(svc.Stop)
	}
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "ok")
	return nil
}

// cmdService is what the Service Control Manager launches.
func cmdService(args []string) error {
	fset := flag.NewFlagSet("service", flag.ContinueOnError)
	dir := fset.String("state-dir", defaultStateDir(), "pasta de identidade, estado e logs")
	if err := fset.Parse(args); err != nil {
		return err
	}
	return svc.Run(serviceName, &handler{stateDir: *dir})
}

type handler struct{ stateDir string }

func (h *handler) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	const accepted = svc.AcceptStop | svc.AcceptShutdown
	status <- svc.Status{State: svc.StartPending}
	w, err := logfile.Open(logPath(h.stateDir))
	if err != nil {
		return false, 1
	}
	defer w.Close()
	log := slog.New(slog.NewTextHandler(w, nil))
	st, err := store.New(h.stateDir, store.DefaultProtector())
	if err != nil {
		log.Error("state directory unavailable", "error", err.Error())
		return false, 2
	}
	cfg, err := st.LoadConfig()
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Error("configuration unreadable", "error", err.Error())
		return false, 3
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- runAgent(ctx, st, cfg, false, log, 0) }()
	status <- svc.Status{State: svc.Running, Accepts: accepted}
	for {
		select {
		case err := <-done:
			cancel()
			if err != nil {
				log.Error("agent stopped", "error", err.Error())
				return false, 4
			}
			return false, 0
		case req := <-requests:
			switch req.Cmd {
			case svc.Interrogate:
				status <- req.CurrentStatus
			case svc.Stop, svc.Shutdown:
				status <- svc.Status{State: svc.StopPending}
				cancel()
				select {
				case <-done:
				case <-time.After(15 * time.Second):
				}
				return false, 0
			}
		}
	}
}
