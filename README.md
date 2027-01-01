<p align="center"><img src="docs/screens/monocyte.svg" width="54" alt=""></p>

<h1 align="center">Monocyte</h1>

<p align="center"><strong>Replay Monad. Follow every instruction. See what it cost.</strong><br>
Written in <strong>Blood</strong> by the $EMO / Emonad Foundation.</p>

<p align="center">
  <a href="#run-it-locally">Quickstart</a> &nbsp;·&nbsp;
  <a href="dashboard/README.md">Dashboard</a> &nbsp;·&nbsp;
  <a href="docs/reference.md">CLI &amp; engine</a> &nbsp;·&nbsp;
  <a href="docs/build.md">Build from source</a> &nbsp;·&nbsp;
  <a href="docs/verification.md">Results</a>
</p>

[![Network pulse showing address-to-address transactions on Monad, block activity and a live transaction list](docs/screens/pulse.png)](dashboard/README.md#network-pulse)

A wallet shows **Success**. For one USDC transfer, that meant **1,674 instructions**, three call frames, two logs and six storage pages. Monocyte lets you follow the transaction through all of them, then replay the block around it.

The local dashboard, `cyte` CLI and offline WebAssembly lab share one [Blood execution engine](evm.blood). The dashboard uses HTML, CSS and JavaScript. Live data comes from read-only Monad RPCs.

> [!IMPORTANT]
> Monocyte is pre-alpha research software. It has no independent security audit. Use it for simulation, debugging and education. Keep wallets, signing keys and custody decisions out of it.

## Run it locally

```sh
git clone https://github.com/LordEmonad/monocyte.git
cd monocyte
```

**Mac with Apple silicon and live data** · On macOS 15 or later with Apple’s Command Line Tools installed, double-click **Install Monocyte.command** in the cloned folder. The first build downloads the pinned Blood toolchain and dependencies, installs **Monocyte.app** in `~/Applications` and opens the dashboard. After that, open **Monocyte** from Spotlight. Close the window to stop the feed. See the [Mac build guide](docs/build.md#mac-with-apple-silicon) for details.

**Windows x64 with live data** · Double-click **Open Monocyte Dashboard.bat** or run the bundled CLI directly from PowerShell. This starts the local server and its feed at [127.0.0.1:8756](http://127.0.0.1:8756). Close the console or press Ctrl+C to stop.

```powershell
.\dashboard\vendor\cyte.exe serve --live --dir dashboard
```

**Saved examples with Node.js 18+** · Run the following command from the same folder. No npm install or RPC key is needed. Choose **Demo snapshot** in Live to explore a recorded feed.

```sh
node dashboard/serve.mjs
```

**Offline in a browser** · Open [demo/index.html](demo/index.html) from disk to run bytecode, compare Monad with Cancun and scan contracts. The embedded Wasm module has zero imports.

## Follow one transfer

Open these examples with the local server running on port 8756. Each uses saved data, so you can reproduce the walkthrough without a live endpoint.

| Open | Look for |
| --- | --- |
| [Transaction trace](http://127.0.0.1:8756/?fixture=trace-usdc#trace) | Follow `transferWithAuthorization` into two delegated calls. Select a frame to isolate its instructions. |
| [Storage pages](http://127.0.0.1:8756/?fixture=pages-usdc#pages) | Six pages account for 75,100 of 144,985 execution gas. Inspect the reads, writes and estimated packing savings. |
| [Block replay](http://127.0.0.1:8756/?fixture=block-demo#block) | See how 46 user transactions fit into seven dependency waves. Pick a cell in the conflict matrix to inspect a dependency. |

[![Monocyte transaction trace with the USDC call tree, decoded events and execution gas](docs/screens/trace.png)](dashboard/README.md#trace)

## Explore the rest

- **[Overview and Live](dashboard/README.md#network-pulse)** track block activity, token movements and gas. Rotate Network pulse, pause the feed or open a block for replay.
- **[Bloodwork](dashboard/README.md#bloodwork)** scans runtime bytecode, deployed addresses or transactions. Each finding includes evidence and a suggested fix. Use it for initial review before an independent audit.
- **[Lab](dashboard/README.md#lab)** runs the same bytecode under two rule sets. Try `CLZ` and compare the instructions and exit statuses.
- **[Receipts](docs/verification.md)** reports observed results, known gaps and measured replay times. The saved corpus covers 58 blocks and 1,304 non-system transactions across three revisions. Every replayed status and log matched its receipt in that sample.

<details>
<summary><strong>Try the engine from PowerShell</strong></summary>

A single cold storage read costs 8,103 gas on Monad Ten and 2,103 on Cancun in this raw-frame example.

```powershell
$cyte = '.\dashboard\vendor\cyte.exe'
& $cyte run 600054 --spec monad
& $cyte run 600054 --spec cancun
```

To fetch the transfer and block from an RPC, run the following commands.

```powershell
$tx = '0xc69f0b7f0537140ba19944a169b115634f9b52cd3ba29d28c7095b3663bc781a'
& $cyte trace $tx --opcodes --limit 50
& $cyte pages $tx --advice
& $cyte block 135619956
```

See the [command reference](docs/reference.md) for endpoint fallback, historical rules and JSON output.

</details>

## Project

[Build and test](docs/build.md) · [Contribute](CONTRIBUTING.md) · [Security](SECURITY.md) · [Known limitations](docs/verification.md#limitations)

Monocyte extends [blood-finance/blood-evm v0.2.0](https://github.com/blood-finance/blood-evm) under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE). The bundled Geist font uses the [SIL Open Font License](dashboard/fonts/geist-license.txt). Independent of Monad Labs and the Blood maintainers.
