# Contributing to Monocyte

Start with the [build guide](docs/build.md). For architecture and execution rules, see the [engine reference](docs/reference.md) and [contributor guide](AGENTS.md).

## Reproduce the behavior

For a replay difference, record the chain, block number, transaction hash, selected revision, expected status and logs, and observed result. A small failing test with public or synthetic input makes the most useful report. For a dashboard issue, include the tab, fixture, OS and window size. Remove credentials and sensitive URLs.

If your report could affect security, use the [private reporting instructions](SECURITY.md).

## Keep changes testable

- Keep the core and Wasm adapter capability-free. RPC calls belong in the CLI. Keep desktop process and file access outside the core. The Wasm module must instantiate with zero imports.
- Test rule changes across the relevant historical boundaries. Preserve the existing Ethereum regression schedules.
- Compare replayed status and logs with their receipts. Keep estimated parallelism and possible storage savings distinct from measured results.
- For parallel changes, check resulting state and per-transaction results against serial execution. Report the workload, build, workers, sample size and median times.
- For dashboard changes, use saved examples, check narrow and wide layouts, and test keyboard navigation and reduced motion.
- Keep generated live feeds, local paths, private endpoints and debug dumps out of commits.

## Before opening a pull request

Run `blood check --all-errors`, `blood lint` and `blood test --release --engine native` for engine changes. Run the [offline checks](docs/build.md#offline-checks) for dashboard, Wasm, fixture or packaging changes. Include the relevant results in your pull request and flag anything you could not run.

Contributions use the existing [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE) terms.
