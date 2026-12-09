// fpagent is the FullPassword Monitor Agent. It always initiates the connection (HTTPS), opens no port, and runs nothing the server sends:
// the server can only hand over validated values for known monitoring parameters.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/trinityrrocha/fullpassword/agent/internal/agent"
	"github.com/trinityrrocha/fullpassword/agent/internal/collect"
	"github.com/trinityrrocha/fullpassword/agent/internal/signing"
	"github.com/trinityrrocha/fullpassword/agent/internal/store"
	"github.com/trinityrrocha/fullpassword/agent/internal/telemetry"
)

// version is set at build time: go build -ldflags "-X main.version=1.2.3".
var version = "0.2.0-dev"

const usage = `FullPassword Monitor Agent %s

Uso:
  fpagent run     -server https://monitor.exemplo.com [-invite fpmi_...] [-state-dir DIR]   executa em primeiro plano
  fpagent status  [-state-dir DIR]                                                         mostra a identidade e o estado
  fpagent selftest                                                                         testa as coletas (CPU, memória, disco, ping) neste computador
  fpagent version

Somente Windows (como administrador):
  fpagent install -code monitor.exemplo.com/XXXX-XXXX-XXXX                  instala e inicia o serviço (código de Adicionar agente)
  fpagent install -server https://monitor.exemplo.com [-invite fpmi_...]   o mesmo, com servidor e convite separados
  fpagent uninstall [-purge]                                                remove o serviço (-purge apaga identidade e logs)
  fpagent start | stop                                                      inicia ou para o serviço
`

func main() { os.Exit(realMain(os.Args[1:], os.Stdout, os.Stderr)) }

func realMain(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintf(stderr, usage, version)
		pauseIfDoubleClicked(stderr)
		return 2
	}
	var err error
	switch args[0] {
	case "version", "-v", "--version":
		fmt.Fprintln(stdout, version)
	case "run":
		err = cmdRun(args[1:], stderr)
	case "status":
		err = cmdStatus(args[1:], stdout)
	case "selftest":
		err = cmdSelfTest(stdout)
	case "service":
		err = cmdService(args[1:])
	case "install":
		err = cmdInstall(args[1:], stdout)
	case "uninstall":
		err = cmdUninstall(args[1:], stdout)
	case "start":
		err = cmdControl("start", stdout)
	case "stop":
		err = cmdControl("stop", stdout)
	case "help", "-h", "--help":
		fmt.Fprintf(stdout, usage, version)
	default:
		fmt.Fprintf(stderr, "comando desconhecido: %q\n\n", args[0])
		fmt.Fprintf(stderr, usage, version)
		return 2
	}
	if err != nil {
		fmt.Fprintln(stderr, "erro:", err)
		return 1
	}
	return 0
}

type commonFlags struct {
	stateDir, server, invite, code string
	allowHTTPLoopback              bool
}

func (c *commonFlags) register(fs *flag.FlagSet) {
	fs.StringVar(&c.stateDir, "state-dir", defaultStateDir(), "pasta de identidade, estado e logs")
	fs.StringVar(&c.server, "server", "", "endereço do servidor (https://...)")
	fs.StringVar(&c.invite, "invite", "", "convite de uso único (opcional se a janela de inscrição estiver aberta)")
	fs.StringVar(&c.code, "code", "", "código de instalação no formato servidor/XXXX-XXXX-XXXX (substitui -server e -invite)")
	fs.BoolVar(&c.allowHTTPLoopback, "allow-http-loopback", false, "aceita http apenas em 127.0.0.1/localhost (testes)")
}

// resolveCode turns -code ("pw.example.com/ABCD-EFGH-JKMN") into the server and the one-use invite. It replaces both flags, so mixing is an error.
func (c *commonFlags) resolveCode() error {
	if c.code == "" {
		return nil
	}
	if c.server != "" || c.invite != "" {
		return errors.New("use -code sozinho: ele já contém o servidor e o convite")
	}
	server, code, err := store.ParseInstallCode(c.code, c.allowHTTPLoopback)
	if err != nil {
		return err
	}
	c.server, c.invite = server, code
	return nil
}

func openStore(dir string) (*store.Store, error) {
	if dir == "" {
		return nil, errors.New("informe -state-dir")
	}
	return store.New(dir, store.DefaultProtector())
}

// prepare saves -server/-invite given on the command line and returns the effective configuration.
func prepare(st *store.Store, c commonFlags) (store.Config, error) {
	cfg, err := st.LoadConfig()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return cfg, err
	}
	if c.server != "" {
		cfg.ServerURL = c.server
	}
	if c.invite != "" {
		cfg.Invite = c.invite
	}
	if cfg.ServerURL == "" {
		return cfg, errors.New("informe -server com o endereço do servidor")
	}
	if _, err := store.ValidServerURL(cfg.ServerURL, c.allowHTTPLoopback); err != nil {
		return cfg, err
	}
	return cfg, st.SaveConfig(cfg)
}

func cmdRun(args []string, stderr io.Writer) error {
	fs := flag.NewFlagSet("run", flag.ContinueOnError)
	fs.SetOutput(stderr)
	var c commonFlags
	c.register(fs)
	cycles := fs.Int("cycles", 0, "para depois de N ciclos ou no primeiro erro (diagnóstico e testes)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := c.resolveCode(); err != nil {
		return err
	}
	st, err := openStore(c.stateDir)
	if err != nil {
		return err
	}
	cfg, err := prepare(st, c)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return runAgent(ctx, st, cfg, c.allowHTTPLoopback, slog.New(slog.NewTextHandler(stderr, nil)), *cycles)
}

func runAgent(ctx context.Context, st *store.Store, cfg store.Config, allowHTTP bool, log *slog.Logger, cycles int) error {
	server, err := store.ValidServerURL(cfg.ServerURL, allowHTTP)
	if err != nil {
		return err
	}
	log.Info("agent starting", "version", version, "server", server.String())
	logSelfTest(ctx, log) // what works under THIS account (the service runs as LocalService), visible in the log
	a := agent.New(st, server, version, log)
	a.Tel = telemetry.NewRunner(collect.NewSystem(), telemetry.LoadQueue(filepath.Join(st.Dir, "telemetry-queue.json"), time.Now), log)
	err = a.Run(ctx, cycles)
	if errors.Is(err, agent.ErrRevoked) {
		return nil // revoked is an orderly end, not a crash
	}
	return err
}

func cmdStatus(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	var c commonFlags
	c.register(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	st, err := openStore(c.stateDir)
	if err != nil {
		return err
	}
	cfg, _ := st.LoadConfig()
	id, err := st.LoadIdentity()
	if err != nil {
		fmt.Fprintf(stdout, "Servidor: %s\nIdentidade: ainda não registrada\n", cfg.ServerURL)
		return nil
	}
	state, _ := st.LoadState()
	fmt.Fprintf(stdout, "Servidor: %s\n", cfg.ServerURL)
	fmt.Fprintf(stdout, "Agente: %s\n", id.AgentID)
	if pub, err := signing.ParsePublicKey(id.PublicKey); err == nil {
		fmt.Fprintf(stdout, "Impressão digital da chave: %s\n", signing.Fingerprint(pub))
	}
	fmt.Fprintf(stdout, "Situação no servidor: %s\n", orDash(state.ServerState))
	if state.Applied != nil {
		fmt.Fprintf(stdout, "Configuração aplicada: revisão %d\n", state.Applied.Revision)
	} else {
		fmt.Fprintln(stdout, "Configuração aplicada: nenhuma")
	}
	fmt.Fprintf(stdout, "Último heartbeat: %s\n", orDash(state.LastHeartbeat))
	if state.Revoked {
		fmt.Fprintln(stdout, "Este agente foi revogado no painel e não se comunica mais.")
	}
	return nil
}

// logSelfTest writes one line per collector. A collector that does not work is a diagnosis, never a reason to stop the agent.
func logSelfTest(ctx context.Context, log *slog.Logger) {
	for _, c := range collect.SelfTest(ctx, collect.NewSystem()) {
		status := "ok"
		if c.Skipped {
			status = "skipped"
		} else if !c.OK {
			status = "unavailable"
		}
		log.Info("collector check", "collector", c.Name, "status", status, "detail", c.Detail)
	}
}

func cmdSelfTest(stdout io.Writer) error {
	failed := 0
	for _, c := range collect.SelfTest(context.Background(), collect.NewSystem()) {
		mark := "OK "
		if c.Skipped {
			mark = "-- "
		} else if !c.OK {
			mark, failed = "ERR", failed+1
		}
		fmt.Fprintf(stdout, "%s %-7s %s\n", mark, c.Name, c.Detail)
	}
	if failed > 0 {
		return fmt.Errorf("%d coleta(s) não funcionam neste computador", failed)
	}
	return nil
}

func orDash(s string) string {
	if s == "" {
		return "—"
	}
	return s
}

func logPath(stateDir string) string { return filepath.Join(stateDir, "logs", "agent.log") }
