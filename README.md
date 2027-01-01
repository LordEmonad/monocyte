<p align="center"><img src="docs/screens/monocyte.svg" width="54" alt=""></p>

<h1 align="center">Monocyte</h1>

<p align="center"><strong>Replay Monad. Follow every instruction. See what it cost.</strong><br>
Written in <strong>Blood</strong> by the $EMO / Emonad Foundation.</p>

<p align="center">
  <a href="https://github.com/LordEmonad/monocyte/releases/latest/download/Monocyte-Windows-x64.zip"><img src="docs/download-windows.svg" width="268" alt="Download for Windows x64 (ZIP)"></a>
  <a href="https://github.com/LordEmonad/monocyte/releases/latest/download/Monocyte-macOS-arm64.zip"><img src="docs/download-mac.svg" width="268" alt="Download for Mac with Apple silicon, macOS 15 or later (ZIP)"></a>
</p>

<p align="center">
  <a href="#run-it-locally">Install guide</a> &nbsp;·&nbsp;
  <a href="https://github.com/LordEmonad/monocyte/releases/latest">Release notes</a> &nbsp;·&nbsp;
  <a href="https://github.com/LordEmonad/monocyte/releases/latest/download/SHA256SUMS.txt">Checksums</a> &nbsp;·&nbsp;
  <a href="dashboard/README.md">Dashboard</a> &nbsp;·&nbsp;
  <a href="docs/reference.md">CLI &amp; engine</a> &nbsp;·&nbsp;
  <a href="docs/build.md">Build from source</a> &nbsp;·&nbsp;
  <a href="docs/verification.md">Results</a>
</p>

[![Network pulse showing address-to-address transactions on Monad, block activity and a live transaction list](docs/screens/pulse.png)](dashboard/README.md#network-pulse)

A wallet shows **Success**. For one USDC transfer, that meant **1,674 instructions**, three call frames, two logs and six storage pages. Monocyte lets you follow the transaction through all of them, then replay the block around it.

The native dashboard, Lab and `cyte` CLI share one [Blood execution engine](evm.blood). All Monocyte application code is Blood. The UI toolkit uses each operating system’s native graphics and window libraries. Live mode uses system curl for read-only Monad RPC calls.

> [!IMPORTANT]
> Monocyte is pre-alpha research software. It has no independent security audit. Use it for simulation, debugging and education. Keep wallets, signing keys and custody decisions out of it.

## Run it locally

- **[Download for Windows x64](https://github.com/LordEmonad/monocyte/releases/latest/download/Monocyte-Windows-x64.zip)** — Extract the complete ZIP and start `Monocyte.exe`. Keep `cyte.exe` and `data` beside it.
- **[Download for Mac](https://github.com/LordEmonad/monocyte/releases/latest/download/Monocyte-macOS-arm64.zip)** — Requires Apple silicon and macOS 15 or later. Extract `Monocyte.app` and put it in `~/Applications`. The app uses a local signature and has no Apple notarization. The [source installer](docs/build.md#mac-with-apple-silicon) builds a copy locally with Apple’s Command Line Tools.

The Windows executable is unsigned. Compare your archive with the [release checksums](https://github.com/LordEmonad/monocyte/releases/latest/download/SHA256SUMS.txt) before use. Choose **Recorded** for the saved snapshot, or launch with `--offline` to skip live ingestion at startup. All saved examples and Lab presets run locally.

## Follow one transfer

Choose **USDC** in each of these views.

| View | Look for |
| --- | --- |
| [Trace](dashboard/README.md#trace) | Follow `transferWithAuthorization` into two delegated calls. Select a frame to isolate its instructions. |
| [Storage pages](dashboard/README.md#storage-pages) | Six pages account for 75,100 of 144,985 execution gas. Inspect reads, writes and estimated packing savings. |
| [Block replay](dashboard/README.md#block-replay) | See how 46 user transactions fit into seven waves. Select a pair in the conflict matrix. |

[![The USDC transfer in the native opcode explorer](docs/screens/trace.png)](dashboard/README.md#trace)

## Explore the rest

- **[Overview and Live](dashboard/README.md#network-pulse)** track block activity, token movements and gas. Rotate Network pulse, pause the feed or open a block for replay.
- **[Bloodwork](dashboard/README.md#bloodwork)** scans runtime bytecode, deployed addresses or transactions. Each finding includes evidence and a suggested fix. Use it for initial review before an independent audit.
- **[Lab](dashboard/README.md#lab)** runs the same bytecode under two rule sets. Try `CLZ` and compare the instructions and exit statuses.
- **[Receipts](docs/verification.md)** reports observed results, known gaps and measured replay times. The saved corpus covers 58 blocks and 1,304 non-system transactions across three revisions. Every replayed status and log matched its receipt in that sample.

<details>
<summary><strong>Try the engine from PowerShell</strong></summary>

A single cold storage read costs 8,103 gas on Monad Ten and 2,103 on Cancun in this raw-frame example.

```powershell
$cyte = '.\cyte.exe'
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

Monocyte extends [blood-finance/blood-evm v0.2.0](https://github.com/blood-finance/blood-evm) under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
