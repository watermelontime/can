# CAN Bus Simulator — Specification V0.5

> Status: **Implemented (V0.6.0).**
> Folder: `sim/`. Fourth tool of the CAN Tools website.

---

## 1. Overview & Goal

A single-page browser tool that simulates **two CAN XL controllers** connected through their
SIC XL transceivers and a cable, and visualizes what happens on the wire during
**arbitration, data transmission, and the ACK phase**.

Each node starts with one Idle bit (recessive) at t = 0 or after its own configurable delay
(`txStartDelay`, §6.4) and decides at the SP of that bit whether it transmits (§7.1.1). The tool computes the complete signal
history (static, one-shot) and renders, **per node**:

- **A hierarchical state trace** (transmitter/receiver → phase → field → bit → bit-phase + SP).
- **Digital waveforms of the selected probes** (default `TX_CC`, `TX_bus`, `RX_CC`; further probes `TXD_TC`, `Vdiff`, `RXD_TC`, `RX_syn`, §13.2).

The visual style is similar to (not identical to) the Frame Generator figures in
"real arb/data bit ratio" mode. Bit-phase segmentation is drawn **discreetly** using
light/opaque shades.

The reference sketches live in [simulation_sketch.pptx](simulation_sketch.pptx):
- **Slide 1** = configuration / block-diagram layout (incl. transceiver **TXD/RXD** pins and the
  transceiver **state visualization**).
- **Slide 2** = per-node trace + waveform layout.

The CAN standard reference is [ISO11898-1_2024_FINAL.PDF](ISO11898-1_2024_FINAL.PDF).

A **Help** link in the page header (as in the other tools) opens a modal dialog with a short user guide
(steps, Simulation Result, limitations of the model incl. "Vdiff is display only" (§10.6), share link).
It closes with "Close", Esc or a click outside the dialog.

---

## 2. Scope & Non-Goals

### In scope
- CAN **XL** frame format only (**XLFF**, 11-bit ID).
- Two fully configurable nodes; each node may start its transmission delayed.
- Simplified ISO 11898-1 controller model (see §7).
- SIC XL transceiver model with propagation delays + SIC/FAST rising-edge asymmetry + PWM decoding.
- Cable delay model.
- Static full-frame computation; no animation, no play/step controls.

### Explicit non-goals (controller model does **NOT** support)
- **No CRC calculation and no CRC check.** The CRC fields are **user-configured values** transmitted verbatim;
  any received CRC is accepted as valid.
- **No error-flag transmission.** On a detected error the node enters **error state and stays
  there forever** (no active/passive error flag is driven on the bus).
- No CAN CC / CAN FD frames.
- No bit-error injection UI beyond what the configurable frame fields allow.
- No message/retransmission logic, no IFS/intermission handling beyond EOF.
- No analog bus model: `Vdiff` (§10.6) is display only; the bus is a digital wired-AND with infinitely steep edges.

---

## 3. Technology Stack & File Structure

Follows the **Frame Generator** pattern: plain HTML/CSS + **ES modules** (`<script type="module">`),
no build step. Shared site chrome via `/can/menu.js` and `/can/footer.js`, shared `../styles.css`
plus a local stylesheet.

```
sim/
  index.html              # page shell + configuration UI + SVG containers
  style_sim.css           # local styles (sliders, trace rows, waveform colors)
  sim_main.js             # entry module: wires UI, orchestrates run, calls draw
  sim_config.js           # config data model, defaults, validation, (de)serialization
  sim_chip.js             # chip packages as SVG: MCU (setup picture), transceiver (setup picture, Configuration View)
  sim_rxd_sync.js         # synchronization of RXD to the node clock (2 flip-flops), RXD -> RX_CC (§7.0)
  sim_btl.js              # BTL: Bit Timing Logic (per node) — segmentation, sync/resync, SP sampling
  sim_bsp.js              # BSP: Bit Stream Processor (per node) — frame format, arbitration, errors, ACK
  sim_bittiming.js        # bit-time math, SP, PWM parameter derivation (shared helpers for BTL/BSP)
  sim_pwm.js              # PWM encoding block (per node) after BTL — ADH…FPC0, PWMO offset, TX_CC symbol gen (§9)
  sim_transceiver.js      # transceiver model: delays, SIC/FAST asymmetry, PWM decode
  sim_tc_wup.js           # transceiver wake-up pattern (WUP) detection, display only (§10.7)
  sim_channel.js          # cc<->tc path delays + cable delay
  sim_engine.js           # top-level simulation loop over fine time grid, produces signal/trace data
  sim_draw.js             # SVG rendering of per-node trace + 3 waveforms
  versionhistory.html     # version log (as in other tools)
```

> File split is a proposal; may be consolidated during implementation. Each module exports
> pure functions / small classes; `sim_main.js` is the only module touching the DOM besides `sim_draw.js`.

---

## 4. Site Integration

IMPORTANT: The CAN Bus Simulator is under active development and not ready for public use.
Do not integrate the site yet. It shall be hidden for initial development and testing purposes.

---

## 5. System Model (block diagram — Slide 1)

```
 Node 1                                   cable                                   Node 2
 ┌──────────┐   t_cc_tc_tx →  ┌──────────┐          ┌──────────┐  ← t_cc_tc_rx   ┌──────────┐
 │  CC (1)  │ ─────────────── │ SIC XL   │ ==bus===│ SIC XL   │ ─────────────── │  CC (2)  │
 │          │ ← t_cc_tc_rx    │ transc.  │ t_cable │ transc.  │   t_cc_tc_tx →   │          │
 └──────────┘                 └──────────┘          └──────────┘                 └──────────┘
```

Signal path, TX direction (controller → bus):
`TX_CC` → (`t_cc_tc_tx`) → transceiver TX decode/drive → (`t_tc_tx` + asymmetry) → `TX_bus` on bus.

Signal path, RX direction (bus → controller):
bus → (`t_cable`) → other transceiver → (`t_tc_rx` + asymmetry) → (`t_cc_tc_rx`) → `RXD` → RXD synchronizer (§7.0) → `RX_CC`.

The **bus level** is the wired-AND of both transceivers' driven levels (dominant `0` wins).

---

## 6. Configuration UI

The page consists of five parts (layout per Slide 1):

1. **Setup** (always visible, light blue): block diagram of both nodes with CAN controller, TXD/RXD,
   SIC XL transceiver, the CAN bus (twisted pair, terminations `T`) and the most important parameters.
   - Blue fields (`.input-field`) are editable copies of parameters: `df`, `t_cc_tc_tx`, `t_tc_tx`,
     `t_cc_tc_rx`, `t_tc_rx`, `t_cable` and, per node, "delay TX start by [field] ns" (`txStartDelay`).
   - Light grey fields (`.result-field`) are read-only values: arbitration bit rate [kbit/s], data bit rate [kbit/s], `t_sync_rx` (= 2 / (f_clk · (1 + df)), worst case, see §7.0; above `t_cc_tc_rx`).
   - Layout per node (white card): one schematic with the MCU package (3D body with beveled edges, flat grey pins, no shadow) containing the CAN controller, the
     transceiver (SO8, drawn like the MCU package, same picture as in the Configuration View; label "Transceiver" / "(TC)" to the right of it, left aligned) and the lines TXD (starts at the CAN controller, ends at the transceiver; color of `TX_CC`)
     and RXD (starts at the transceiver, ends at the CAN controller; color of `RX_CC`). Grey arrows mark
     the delays: `t_cc_tc_tx` (as long as TXD), `t_cc_tc_rx` (from the transceiver to "sync"), `t_sync_rx` (from "sync" to the CAN controller) and `t_tc_tx` / `t_tc_rx` (along the transceiver).
     Labels are above their field and left aligned with it; exceptions (label, field, unit in one line):
     "delay TX start by [field] ns" and "t_cable: [field] ns". `df` is at the same height as "Arb. [kbit/s]".
   - RXD passes a synchronization flip-flop ("sync", clock triangle on the right; same colors and font as the CAN controller)
     inside the MCU, centered between the CAN controller and the lower MCU edge. Tooltip (`view.syncTooltip`):
     "Synchronization to CAN Clock via 2 flip-flops." One symbol represents both flip-flops
     (model: §7.0). `RX_CC` is the signal at the output; `t_cc_tc_rx` ends at the input.
   - Measurement points of the waveforms are marked in each node by an oscilloscope probe; its grip has the waveform color and
     carries the waveform name: `TX_CC` / `RX_CC` at the upper end of the TXD / RXD arrow (at the CAN controller, for `RX_CC` = output of "sync"; cable running outwards and up),
     `TX_bus` on the stub directly below the transceiver (it is the level driven by this node, not the resulting bus level).
     Further probes: `TXD_TC` at the tip of the TXD arrow, `RXD_TC` at the start of
     the RXD arrow (both at the transceiver pins, same height), `RX_syn` on RXD at the input of "sync", `Vdiff` on the stub opposite of `TX_bus`.
     The grip gets longer for long names. Every probe has a tooltip (`view.probeTooltips[key]`, key = `PROBE_KEYS`),
     also shown at its check box in "⚙ Probes" and at its waveform name (§13.2).
   - **"⚙ Probes"** (right of the heading "Setup"): drop-down with one check box per probe, in signal order
     `TX_CC`, `TXD_TC`, `TX_bus`, `Vdiff`, `RXD_TC`, `RX_syn`, `RX_CC` (`PROBE_KEYS`, `cfg.probes`).
     Default: `TX_CC`, `TX_bus`, `RX_CC`. Only selected probes are drawn in the Setup and shown as waveforms in the
     Simulation Result (§13.2). The selection is part of the share link (`probes`) and can be set by an example
     (`probes`, omitted keys keep their default). Clicking outside closes the drop-down.
   - The check box **"show probes"** (right of "⚙ Probes", default on) only shows / hides the probe symbols in the Setup;
     it is not part of the share link.
   - CAN bus: twisted pair in the colors `canBusColorWire1` / `canBusColorWire2` (`view.colors` in `sim_config.js`; default: color of `TX_bus` and white), terminations "Term Ω", `t_cable` directly below the bus.
   - Node 1 is left aligned; the gap between Node 1 and Node 2 follows the page width, but is at most 800 px.
2. **Example Configurations** (hide/show button, hidden by default, green):
   - Column **Example**: drop-down + **Load** button. The entries are defined in
     `EXAMPLE_CONFIGS` (`sim_config.js`). Loading resets all parameters to their defaults and then applies
     the values given in the example; omitted parameters keep their default. Besides the node and bus
     parameters (incl. `txStartDelay` of each node) an example can set `showSicTime` ("SIC active recessive", default off), `showPhaseError` ("Phase Error",
     default off), `showTransceiver` ("Transceiver state", default on), `showTcWup` ("Transceiver WUP detection", default off), `probes` (probe selection, §6) and `markers` (list of pinned marker times in ns, default none).
   - Column **Description**: shows the `description` of the example currently selected in the drop-down
     (updates on selection, not only on Load). Each example defines its own `description` text:
     line break = new line, empty line = new paragraph, lines starting with `- ` = bullet list,
     lines starting with `1. ` = numbered list, `**text**` = bold.
3. **Evaluation View** (hide/show button, hidden by default, green): calculations per node (§6.7).
4. **Configuration View** (hide/show button, hidden by default, green):
   - **Node 1 Configuration** and **Node 2 Configuration**, each with the columns:
     Input 1 (transceiver type, example configurations, CAN clock), Input 2 (bit timing parameters),
     Output 1 (bit timing properties), Output 2 (bit timing visualization, as in `xl_bt/`),
     Input 3 (transceiver parameters), Input 4 (channel parameters), Input 5 (frame).
   - Node 2 has the button row **"Copy from Node 1"** `[all] [clk] [bit timing] [transceiver] [MCU] [frame]`
     after its title (§6.2).
5. **Simulation Result** (light blue): button row (−, +, Fit, zoom info) and the figure (§13).

Setup and configuration fields are bound to the same data model: a change in one place updates all copies.
The simulation runs automatically (debounced) after every valid change; there is no "Run" button.
All numeric inputs are validated; invalid values are flagged inline (`.input-error`), configuration errors are
listed above the setup.

A header button **"Copy link with settings"** copies a share link (§6.8).

### 6.1 Per-node — Operation mode (Input 1 / Input 2)
| Field | Control | Default | Notes |
|---|---|---|---|
| Transceiver type | buttons FD / SIC / SIC XL | SIC XL | Only SIC XL is simulated; FD and SIC are shown disabled. The selected type is blue. |
| Transceiver Mode Switching (TMS) | checkbox | ON | Enables SIC→FAST switch + PWM in data phase. |
| TDC | checkbox | OFF | Shown (incl. SSP offset / SSP) for later CC/FD use; no effect on the simulation. |
| Clock frequency | number (MHz) | 160 | |
| Clock tolerance `df` | number field, step 0.1 (spin buttons) | Node 1: 0.2, Node 2: −0.2 | Relative clock deviation in %, may be **negative** (slower clock); **independent configuration parameter per node**. |

### 6.2 Per-node — Bit timing (Input 2)
Defaults (clock, bit timing, TMS) are taken from preset `cfg01` (`DEFAULT_PRESET` in `sim_config.js`):

| Parameter | Arb default | Data default |
|---|---|---|
| BRP (shared by both phases) | 1 | 1 |
| Prop seg (tq) | 191 | 0 |
| Phase seg 1 (tq) | 64 | 4 |
| Phase seg 2 (tq) | 64 | 3 |
| SJW (tq) | 64 | 3 |
| tq/bit | 320 | 8 |
| Resulting bit rate | 500 kbit/s | 20 Mbit/s |

With clk = 160 MHz → tq = 6.25 ns. Arb bit = 2000 ns; data bit = 50 ns.

**"Load Example"** (Input 1) loads a predefined configuration into **this node**: clock frequency,
bit timing (arb + data) and TMS; `df` and frame contents stay unchanged. Each example is defined by one line in
`BT_PRESETS` (`sim_config.js`): unique internal ID, drop-down label and values.
SyncSeg is always 1 tq. SP = after (Sync + Prop + PhaseSeg1).

**"Copy from Node 1"** (Node 2 only) copies Node 1 parameters to Node 2 in chunks, one button per chunk
(`COPY_CHUNKS` in `sim_main.js`); `txStartDelay` is never copied:

| Button | Copied parameters |
|---|---|
| all | all chunks below |
| clk | clock frequency, `df` |
| bit timing | bit timing (arb + data, BRP), TMS, TDC |
| transceiver | transceiver type, transceiver parameters (Input 3) |
| MCU | MCU delays `t_cc_tc_tx`, `t_cc_tc_rx` (Input 4) |
| frame | frame content (Input 5) |

**PWM configuration** (derived like the XL BT tool, read-only): `PWMO`, `PWML`, `PWMS`
(clock-period counts). Used by the PWM encoder and transceiver PWM decode (§9, §10).
Output 1 / Output 2 show the derived bit timing properties and drawings as in `xl_bt/`.

### 6.3 Per-node — Frame (XLFF, 11-bit ID) (Input 5)
Input 5 is laid out as in the Frame Generator: frame type (fixed "CAN XL: XBFF (ID11)"), ID (hex), DLC (0–2047),
RRS, SEC, SDT (hex), VCID (hex), AF (hex), PCRC (hex, 13 bit), data bytes (hex, textarea), FCRC (hex, 32 bit).

Fields in transmission order per ISO 11898-1 XL data frame:
SOF, ID[28:18], RRS, IDE, FDF, resXL/XLF marker, SBC bits, SDT, SEC, VCID, 
DLC (payload length), AF (acceptance field), **PCRC (13-bit)**, payload data, **FCRC (32-bit)**,
CRC delimiter, ACK slot, ACK delimiter, EOF.
The XLFF field list and sizes follow the XL frame definition in `frame/frame_definitions.js`.

> CRC is **never computed**: both CRCs are **user-editable** values transmitted verbatim (allowing worst-case
> stuff/edge patterns) — PCRC default `0x155`, FCRC default `0x55555555`. They are part of the frame chunk
> ("Copy from Node 1" → frame), the example configurations and the share link.
> ACK slot handling: see §7.5.

**Default frame contents** (chosen so arbitration yields a clear winner/loser):

| Field | Node 1 | Node 2 |
|---|---|---|
| ID | 0x547 | 0x567 |
| RRS | 0 | 0 |
| SEC | 0 | 0 |
| SDT | 0x88 | 0x88 |
| VCID | 0x33 | 0x33 |
| AF | 0x01234567 | 0x01234567 |
| DLC | 0 | 0 |
| data | 0x11 | 0x22 |
| PCRC | 0x155 | 0x155 |
| FCRC | 0x55555555 | 0x55555555 |

### 6.4 Channel delays (per node; `t_cable` shared on the bus, only adjustable in the Setup)
| Symbol | Meaning | Default |
|---|---|---|
| `t_cc_tc_tx` | CC → transceiver (TX path) | 10 ns |
| `t_cc_tc_rx` | transceiver → input of the RXD synchronizer (RX path), without the synchronization delay (§7.0) | 15 ns |
| `t_cable` | transceiver ↔ transceiver (bus propagation) | 20 ns |
| `txStartDelay` (per node) | The node is idle (Role = Idle) until this time, then sends one Idle bit before its SOF; at the SP of the Idle bit it becomes transmitter (recessive sampled) or receiver (dominant sampled). A recessive→dominant edge seen before that SP is a hard sync: the Idle bit starts at the edge or, if it already started, is lengthened (§7.1.1) | 0 ns |

### 6.5 Transceiver (per node, SIC XL) (Input 3)
| Symbol | Meaning | Min (ISO 11898-2) | Max (ISO 11898-2) |
|---|---|---|---|
| `t_tc_tx` | transceiver TX pin → bus | 0 ns |  80 ns (default)|
| `t_tc_rx` | bus → transceiver RX pin | 0 ns | 110 ns (default)|
| `a_sic_tx` | SIC-mode asymmetry added to rising edge, TX | -10 ns | +10 ns (default)|
| `a_sic_rx` | SIC-mode asymmetry added to rising edge, RX | -20 ns | +15 ns (default)|
| `a_fast_tx` | FAST-mode asymmetry added to rising edge, TX | -5 ns | +5 ns (default)|
| `a_fast_rx` | FAST-mode asymmetry added to rising edge, RX | -5 ns | +5 ns (default)|
| `tselect_threshold` | preselection time (§10.3) | 500 ns | 980 ns (default 700 ns) |
| `t_pas_rec_start` | SIC active recessive duration (§10.5) | 0 ns | 530 ns (default) |
| `SIC→FAST` / `FAST→SIC` | mode switch thresholds (§10.4) | — | default 205 ns / 245 ns |
| `t_wake` | wake-up timeout, WUP detection (§10.7) | 800 µs (default) | 10000 µs |
| `t_filter` | CAN activity filter time t_Filter(1000), WUP detection (§10.7) | 150 ns | 950 ns (default 550 ns) |
| `t_flag` | wake-up pattern signalling, WUP detection (§10.7) | 0 ns | 250 ns (default) |

Each asymmetry is a **slider** ranging within the ISO-defined bounds (as specified in the table). Asymmetry is applied **only to the rising (recessive-going) edge**.

All channel delays (§6.4; except `t_cable`) and transceiver parameters except `SIC→FAST` / `FAST→SIC` are set with a **slider
(step 1 ns; `t_wake` step 1 µs)** plus a number field showing the value; slider ranges are defined in `SLIDER_RANGES`
(`sim_config.js`). `SIC→FAST` / `FAST→SIC` remain plain number fields.

> The Min/Max bounds are ISO 11898-2 placeholders (final values to be provided by the user); the **default** value equals the Max column.

### 6.6 Central / global configuration
All essential parameters shall be user-configurable from a **central place** (`defaultView()` in
`sim_config.js`), including:
- Colors of the waveforms and graphics (incl. SP line `spLine`, the four bit-phase greys
  `segSync` / `segProp` / `segPs1` / `segPs2`, transceiver state colors, preselection colors
  `tcPreFastTx` / `tcPreFastRx`, role colors `roleTx` / `roleRx` / `roleIdle`, phase error colors
  `pePosLight` / `pePosDark` / `peNegLight` / `peNegDark` / `peNoSync`).
- Field colors `fieldColors`, keyed by field ID (`sofField`, `arbField`, `ctrlField`, `dataField`, `crcField`,
  `ackField`, `eofField`); display names come from `FIELD_NAMES` (`sim_bsp.js`).
- Row names (`rowNames`, incl. `tcState`, `tcPreselect`).
- Bit length of data bits (pixels).
- Font sizes: node headline, and one common size for row names and bit/field/state names.
- SP line style: width, dash pattern, opacity.
- Waveform line width `waveLineWidth`, waveform row height `rowHeightWave` and signal height `waveAmplitude`
  (one value each for all waveforms); top/bottom margin of the signal in its row = `(rowHeightWave − waveAmplitude) / 2`
  (not limited; an odd difference gives a half-pixel margin).
- Band row height `rowHeightBand` (Role … Bit phase, Phase error, TC state, TC preselect, TC WUP state, TC mode).
- Separator lines between the row names (`rowLineNameSeparator`: color, width).
- Vdiff (§13.2): signal height `waveAmplitudeBus`, edge duration `vdiffEdgeNs`, level labels `vdiffLevelNames` /
  `fontSize.vdiffLevel`; undetermined level `busUndefinedColor`, `busUndefinedOpacity`.
- CAN clock (§13.2): color `canClockColor`, rectangle fill opacity `canClockFillOpacity`, threshold
  `canClockMinPeriodPx`, row name `rowNames.canClock`, tooltip `canClockTooltip`.
- High ohmic line style on `TX_bus` (`hiZLine`: width, dash pattern; color = `tx_bus`).
- Marker style: cursor and pinned-marker color/width, readout font size and background, click distance for
  removing a pinned marker.
- Zoom: step factor, min/max data bit width (px), mouse-wheel scroll speed.
- Error-state text.
- Horizontal scaling / zoom preferences.
- Transceiver-specific settings.
- default values for all configurable parameters.

### 6.7 Evaluation View
One table per node ("Calculation for Node n"), columns Parameter | Value (with unit ns) | Formula | Description.
`df` is ignored (nominal clock), except for `t_sync_rx`. For Node 1 (Node 2 with indices swapped):

| Parameter | Formula | Description |
|---|---|---|
| `t1_propseg` | PropSeg_arb · BRP / f_clk1 | PropSeg duration (arbitration phase) |
| `t1_sync_rx` | 2 / (f_clk1 · (1 + df1)) | RXD synchronization delay, worst case (§7.0) |
| `t1_cable_max` | t1_propseg / 2 − t1_cc_tc_tx − t1_tc_tx − t2_tc_rx − t2_cc_tc_rx − t2_sync_rx | maximum supported cable length |
| `t_n1_n2` | t1_cc_tc_tx + t1_tc_tx + t_cable + t2_tc_rx + t2_cc_tc_rx + t2_sync_rx | Node 1 ⇒ Node 2 one way propagation delay |
| `t_round_trip` | t_n1_n2 + t_n2_n1 | round trip delay (2 · one way with identical transceivers) |

Transceiver asymmetries are not included.

### 6.8 Share link
"Copy link with settings" copies `…/sim/index.html#cfg=<JSON>` to the clipboard (button shows "Link copied!").
The JSON contains all user parameters (per node: clock, `df`, TMS, TDC, transceiver type, `txStartDelay`,
bit timing, channel, transceiver, frame; bus: `t_cable`), the probe selection (`probes`) and the pinned markers (times in letter order, `null` = free letter). Zoom level, view visibility and
`defaultView()` settings are **not** included. On page load the hash is applied before the UI is built; only
known keys with matching types are taken over (untrusted input), everything else keeps its default.

---

## 7. CAN Controller Model (simplified ISO 11898-1)

Each node's controller is modelled as **two cooperating state machines**, mirroring real CAN
controller architecture. This separation keeps bit-level timing independent from frame-level logic.

```
        ┌──────────────────────────────┐      sampled bit value at Sample point, bit boundary (= sample point) tick
        │  BTL — Bit Timing Logic       │ ───────────────────────────────────────▶ ┌──────────────────────────────┐
        │  (knows only "what a bit is") │                                           │  BSP — Bit Stream Processor   │
 RX_CC ─▶  • bit-time segmentation      │ ◀─────────────────────────────────────── │  (knows the frame format)     │
        │  • SyncSeg/Prop/PS1/PS2       │      next TX bit value, TX enable         │                               │
 TX_CC ◀─  • sampling at SP             │                                           └──────────────────────────────┘
        │  • hard sync + resync (SJW)   │
        └──────────────────────────────┘
```

### 7.0 RXD Synchronizer (`sim_rxd_sync.js`)
The asynchronous `RXD` signal is synchronized to the clock of the node by a shift register of **2 flip-flops**
(`RXD_SYNC_STAGES`), clocked by the node clock (incl. `df`): `RXD` → FF1 → FF2 → `RX_CC`.
- Every edge on `RX_CC` is located at a clock edge of the node, 1 … 2 clock periods after the edge on `RXD`.
  Pulses on `RXD` between two clock edges are not seen.
- The controller (BTL) runs on the same clock: at a clock edge it sees the `RX_CC` level from before this edge.
- An `RXD` edge exactly at a clock edge is taken at the next clock edge.
- The synchronizer is always active. Metastability is not modelled.
- The engine provides both signals per node: `rxd` (before) and `rxcc` (after the synchronizer), as well as the
  "active recessive" phases `rxdActRec` / `rxActRec`. Only `RX_CC` is drawn.

### 7.1 BTL — Bit Timing Logic
Operates purely at the level of a **single bit**. It knows nothing about fields, frame structure,
or arbitration. Responsibilities:
- Internal bit-time segmentation into **SyncSeg, PropSeg, PhaseSeg1, PhaseSeg2** (exposed for drawing).
- **Synchronization** (see §7.1.1), adjusting PhaseSeg1 (lengthen) / PhaseSeg2 (shorten) by up to SJW tq based
  on the measured phase error, per ISO 11898-1.
- **Sampling** the incoming level (`RX_CC`) at the **Sample Point** (`Sync + Prop + PhaseSeg1` from bit start).
- Driving the bit level provided by the BSP onto `TX_CC` for the duration of the bit
  (NRZ outside the PWM region, PWM symbols from ADH to FCP0 when TMS is ON — see §9).
- Emitting, each bit, to the BSP: the **sampled bit value** and a **bit-boundary tick**;
  also exposes the current bit-phase for the trace.

The two nodes run independent clocks (`df` each) inside their BTLs → edges drift relative to each other;
this drift drives the arbitration/sample-point behaviour the tool visualizes.

#### 7.1.1 Synchronization rules
- Synchronization is performed in **tq granularity**. The BTL counts node clock periods → time quanta and
  evaluates `RX_CC` at the **end of every tq**.
- **Edge timing:** an edge that happens in tq `q` is seen at the end of tq `q`; the phase error is `e = q`
  (SyncSeg = tq 0). If the edge happens in the **SyncSeg** (no resync necessary), the CC sees the new value at
  the end of the first tq. A resync is necessary when the (falling) edge happens **outside the SyncSeg**.
- Synchronization (hard sync and resync) only on **recessive→dominant** edges.
- When a synchronization makes a bit start at the edge, the edge tq (already elapsed) becomes the **SyncSeg** of
  that bit.
- **Hard synchronization:**
  - **Idle bit and SOF:** Each node is idle (drives recessive, Role = Idle) until `txStartDelay` (quantized to
    its clock; 0 = start of the simulation), then sends one **Idle bit** (recessive, arbitration bit timing,
    Field / SubField / Bit = "Idle") before its SOF. At the **SP of the Idle bit** the node decides:
    - `RX_CC` recessive: the node becomes **transmitter** at once (Role changes at the SP); it sends its SOF
      from the end of the Idle bit on.
    - `RX_CC` dominant: the node becomes **receiver** at once; the Idle bit was the other node's SOF, the node
      follows the other node's frame from ID28 on (the bit stays labeled "Idle").
  - **Hard sync before the SP of the Idle bit:** before its Idle bit the node evaluates `RX_CC` at the end of
    every (arbitration) tq. A recessive→dominant edge before the SP of the Idle bit is a hard sync, the decision
    is made at the (shifted) SP:
    - edge before `txStartDelay` (no Idle bit yet): the Idle bit starts at the edge, the edge tq becomes its
      SyncSeg. An edge seen in the same tick as `txStartDelay` has priority (hard sync first).
    - edge during the Idle bit: the Idle bit keeps its start; its PhaseSeg1 is lengthened by the full phase
      error (no SJW limit, like the DL1 hard sync). SP and bit end are the same as if the bit restarted at the edge.
  - **Hard sync after the SP of the Idle bit** (node is transmitter): the node's SOF starts at the edge
    (PhaseSeg2 of the Idle bit shortened).
  - **SOF:** Hard sync at SOF follows the general rules: a **receiver** always hard-syncs,
    a **transmitter only on early edges** (the received SOF edge is a late edge while the transmitter is already
    sending `0`, so it is not used).
  - **XLF → resXL** edge (receivers only): if the edge is seen after the SP of XLF or during resXL, resXL
    starts at the edge.
  - **DL1** edge, i.e. the edge at the end of the DH\* bits (receivers only), hard sync without SJW limit:
    - edge after the SP of the current DH bit: PhaseSeg2 of the DH bit is shortened, the next bit starts at the edge;
    - edge after the SyncSeg but before the SP: PhaseSeg1 of the current bit is lengthened by the full phase error.
    Whether the bit is DL1 is decided only at its SP: `0` sampled → DL1, `1` sampled → DH\*.
  - A hard sync (like a resync) is only performed if the value sampled at the **previous SP was recessive**.
- **Resynchronization:**
  - only if the value sampled at the **previous SP was recessive**;
  - at most **one synchronization between two sample points**;
  - edge in SyncSeg (`e = 0`): no resynchronization;
  - **late edge** (edge tq before the SP): PhaseSeg1 is lengthened by `min(e, SJW)`;
  - **early edge** (edge tq after the SP): PhaseSeg2 is shortened by `min(|e|, SJW)`;
  - a **node sending dominant ignores late edges** (it is already sending `0`). This applies to transmitters and
    to receivers: a receiver also sees its own edge (e.g. when driving the ACK slot dominant), which is always
    late and therefore never used for synchronization;
  - **arbitration phase:** all nodes resynchronize (arbitration SJW);
  - **data phase:** only **receivers** resynchronize (data SJW); the transmitter never resynchronizes.
- The bit-rate switch happens at the bit boundaries (ADH is an arbitration-phase bit, DH1 the first data-phase bit;
  the last data-phase bit is FCP0).

### 7.2 BSP — Bit Stream Processor
Operates at the level of the **bit stream / frame**. It consumes sampled bits and bit ticks from the BTL
and produces the next bit to transmit. Responsibilities:
- Maintains the **frame state**: phase (arbitration / data), field, bit index within field, bit name.
- **Arbitration:** when transmitting recessive but the BTL samples dominant at the SP, the node **loses**
  arbitration and switches to **receiver** for the rest of the frame (no error).
- **Stuff-bit generation** per ISO 11898-1 for XLFF:
  - **Dynamic bit stuffing** from SOF to IDE: after 5 consecutive equal bits a bit of the inverse value is
    inserted; the last dynamic stuff bit can be inserted after the IDE bit.
  - **Fixed bit stuffing** in the control field, data field and FCRC sequence: stuff rate 11, i.e. a fixed stuff
    bit is inserted after each 10th frame bit, counted from and including the DL1 bit in the ADS. Its value is the
    inverse of the preceding bit. The last fixed stuff bit is in the FCRC sequence (latest possible position:
    directly after FCRC bit 0; the actual position depends on the DLC).
  - A receiver detects a form error if a fixed stuff bit has the same value as its preceding bit (covered by
    the receiver's sampled-vs-expected check, §7.4a).
  - **SBC** (3 bits) is computed from the number of dynamic stuff bits (0–3; SBC2, SBC1 = Gray code,
    SBC0 = parity), same table as the frame tool (`frame/SPECIFICATION.md` §5.3):
    0 → `001`, 1 → `010`, 2 → `111`, 3 → `100`.
- **ACK transmission:** the **transmitter sends the ACK slot recessive (`1`)**; every **receiver drives the
  ACK slot dominant (`0`)**.
- **ACK validation:** the transmitter checks that the ACK slot is read back dominant; otherwise it detects an
  ACK error.
- **Error detection:** bit errors, stuff errors, form errors, ACK errors — all detected **on bit level**
  (CRC value errors are **not** checked).
- Decides the next `TX_CC` bit value (and TX-enable) handed back to the BTL.
- Provides the PWM block (§9) with its control information: PWM start/stop and transmitter/receiver role.

The BSP tracks and exposes, for the trace: role (transmitter/receiver), phase, field, bit name
(the per-bit phase segmentation and SP come from the BTL).

### 7.3 Explicitly unsupported (per §2)
- No CRC calc, no CRC check (CRC sent as-is, any CRC accepted) — handled in the BSP as pass-through.
- No error-flag transmission. On detected error → **error state forever** (BSP freezes the node).

### 7.4 Transmit bit-error check
- Compare the driven `TX_CC` bit vs the value the BTL sampled from `RX_CC` at the SP
  (accounting for arbitration/ACK exceptions handled by the BSP).
- A **transmitter ignores any error from the beginning of the ADH bit to the end of the FCP0 bit**.

### 7.4a Receiver error check
- A **receiver always detects errors**: the level sampled at the SP must match the expected frame bit.
- The **sampled value of the ADH bit is ignored** by transmitter and receiver.
- **Exception — tolerance at the beginning of the data phase** (number of DH* bits seen):
  - **Min:** after ADH the receiver requires **DH1** (sampled `1`); otherwise an error is detected.
  - After DH1, each following bit is interpreted as **DH2** when sampled `1`, or as **DL1** when sampled `0`.
    The same applies to DH2 … DH5 (next bit = DH3 … DH6 or DL1).
  - **Max:** at most DH1 … DH6 are tolerated. After DH6 a `0` must be sampled (= DL1);
    otherwise an error is detected.
  - Hence DH2 … DH6 may or may not be present; the receiver's following bits shift accordingly
    (incl. the position of its ACK slot).

### 7.5 Arbitration & ACK scenario (default)
1. Each node sends one Idle bit at t = 0 or after its `txStartDelay` and becomes transmitter at its SP
   (§7.1.1, own bit timing, no SOF hard sync for a
   transmitter) and both transmit their configured frames.
2. During arbitration, the node that sends recessive but reads dominant at SP loses and becomes receiver.
3. The winner continues transmitting through control/data/CRC.
4. In the ACK slot, the transmitter sends recessive and the receiver drives dominant; the transmitter validates
   the ACK (dominant read back).
5. On any detected error at either node → that node prints "error detected" and stops updating (§13.4).

---

## 8. Bit Timing & Time Base

- Internal time: **floating-point nanoseconds**. Signal edges placed at exact computed times.
- A node's nominal tq = `BRP / clk_freq`. `df` scales the **clock frequency**: `F' = F · (1 + df)`, hence
  `T' = 1 / F' = T / (1 + df)` and actual tq = `BRP · T'` (a positive `df` means a faster clock).
- Controller events (BTL/BSP/PWM) happen at the node's clock ticks; transceiver delays/asymmetry and cable delay
  are added as exact ns values on the edge lists, so ns-scale and tq-scale timing combine exactly.

---

## 9. PWM Model (CAN XL data phase)

Per the user's decision:
- **`TX_CC` carries PWM symbols** inside the **PWM region** (ADH … FCP0, see below) when TMS is ON,
  using `PWMO` / `PWML` / `PWMS` (clock-period based), consistent with the XL Bit Timing tool.
- **The transceiver decodes each PWM symbol at the END of the symbol**, producing a clean logical level.
- **`TX_bus` and `RX_CC` are plain digital `0`/`1`** (post-decode levels), not PWM.
- Outside the PWM region (and always when TMS is OFF), `TX_CC` is a plain NRZ level (no PWM).

**PWM encoding specifics:**
- PWM encoding applies to **both the transmitting and the receiving node**.
- The PWM block gets its control information **from the BSP**: (a) **when to start** (ADH) and stop (FCP0)
  PWM encoding, and (b) whether the node is **transmitter or receiver**.
- A **transmitter** always sends PWM symbols that **start with `1`, then continue with `0`**.
  - The start is delayed by **PWMO** (PWM offset) relative to the start of ADH.
  - The **first two PWM symbols are always `PWM_0` symbols**, i.e. encoded as if `TXD` were `0`
    (although the ADH bit is `1`).
- A **receiver** always sends PWM symbols that **start with `0`, then continue with `1`** on its `TX_CC`;
  however the receiving node's transceiver is high-ohmic on the bus and does **not** decode/forward these symbols.
  - **PWMO is ignored**: without PWM decoding the symbol alignment is irrelevant, so the symbols start
    right at the beginning of ADH.
- The part of the symbol at the encoded bit level lasts `PWML`, the other part lasts `PWMS`.
- PWM encoding is a **dedicated block placed after the BTL**. It runs as a **continuous symbol stream** from the
  **start of the ADH bit** (plus PWMO for a transmitter) to the **end of the FCP0 bit**.
  At the beginning of each PWM symbol the encoder evaluates the current `TX_CC` bit level (NRZ) and emits the
  corresponding symbol. Symbols are not aligned to individual bits.
- Symbol length, `PWML`, `PWMS` and `PWMO` are clock-period based and therefore scaled by the node's `df`.
- Symbol count per bit and the `PWMO` / `PWML` / `PWMS` derivation reuse `getPWMsymbolsPerBit` from `xl_bt/script_main.js`.

---

## 10. Transceiver Model (SIC XL)

Each node has its own transceiver parameters (§6.5). Each transceiver is modelled as a
**state machine** plus signal delay / asymmetry / PWM-decode logic.

### 10.1 Pins
- **TXD:** transceiver input from the controller, connected to `TX_CC`.
- **RXD:** transceiver output to the controller, connected to `RX_CC` via the RXD synchronizer (§7.0).
- **Bus:** differential side; its digital value is `TX_bus`.

In **all** states the transceiver keeps **receiving** from the bus.

### 10.2 States
| State | Drives bus? | Notes |
|---|---|---|
| **SIC** (default) | yes — sends `0` & `1` | Slow / arbitration mode. |
| **FAST_TX** | yes — sends `0` & `1` | Fast data mode, transmitting node. |
| **FAST_RX** | no — high-ohmic, sends nothing | Fast data mode, receiving node. |

### 10.3 Preselection (while in SIC mode)
- A **single counter** restarts after **every edge on TXD**.
- When the counter reaches `tselect_threshold = 700 ns`, the transceiver **preselects** its FAST target:
  - TXD = `0` at threshold → preselect **FAST_TX**.
  - TXD = `1` at threshold → preselect **FAST_RX**.
- By default, FAST_RX is preselected if no other condition is met.

### 10.4 Transitions
- **SIC → FAST_TX** (FAST_TX preselected): distance between two **rising** edges ≤ `205 ns`.
- **SIC → FAST_RX** (FAST_RX preselected): distance between two **falling** edges ≤ `205 ns`.
- **FAST_TX → SIC:** distance between two **rising** edges > `245 ns`.
- **FAST_RX → SIC:** distance between two **falling** edges > `245 ns`.
- FAST → SIC is detected by **timeout**: the switch happens `245 ns` after the last relevant edge if no further
  edge arrives (not only when the next edge eventually arrives).

With PWM active (§9) the transmitter's `TXD` shows one rising edge per symbol and the receiver's `TXD` one
falling edge per symbol, so the transmitter enters FAST_TX and the receiver enters FAST_RX during the PWM region.

### 10.5 Signal path
1. **TX direction:** take `TXD` (= `TX_CC` after `t_cc_tc_tx`), derive the bus level according to the state,
   then drive the bus after `t_tc_tx`. Add asymmetry to the **rising edge** only: `a_sic_tx` in SIC mode,
   `a_fast_tx` in FAST mode.
   - **SIC:** the transceiver outputs exactly what it sees on `TXD` (pass-through, incl. any PWM symbols that
     arrive before the switch to FAST).
   - **Active recessive (SIC only):** after a rising edge in SIC mode and after entering SIC (FAST timeout) the
     transceiver actively drives recessive for `t_pas_rec_start` (on bus time, from the TX_bus edge). The phase
     ends early when the bus is driven dominant again or the transceiver leaves SIC. Display only (logic level `1`).
     On **FAST_RX → SIC** the driven recessive level and the active recessive phase start `t_tc_tx` after the
     switch, **without** TX asymmetry (same moment the high ohmic display ends).
   - **FAST_TX:** every PWM symbol (rising edge to next rising edge on `TXD`) is decoded in a simple way at the
     **end of the symbol**: `PWM_0` → `0`, `PWM_1` → `1` (high time > half the symbol length → `PWM_1`).
     The transceiver does **not** know about the two forced `PWM_0` symbols at the beginning of ADH (§9); they
     are decoded as `0` like any other symbol.
   - **Entering FAST_TX:** the switch happens at the **end of the first PWM symbol** (the rising edge that
     completes it, §10.4). At that moment the first symbol is decoded and from then on **only decoded symbol
     values** are forwarded to `TX_bus` (with the transceiver delay); `TXD` is no longer passed through.
   - Attention: start of PWM symbol decoding introduces an additional delay of one PWM symbol (= time jump).
   - Attention: stop of PWM symbol decoding removes the additional delay of one PWM symbol (= time jump).
   - In **FAST_RX** the transceiver does not drive the bus (high-ohmic → recessive); PWM on `TXD` is **not**
     decoded/forwarded. The high-ohmic state is simulated as `1` but recorded separately for display: it starts
     `t_tc_tx` after entering FAST_RX and ends `t_tc_tx` after leaving FAST_RX (no asymmetry).
2. **Bus:** wired-AND of both transceivers (dominant `0` wins).
3. **RX direction:** each transceiver receives the wired-AND of its **own** bus output (no cable delay) and the
   **far** transceiver's bus output delayed by `t_cable`; then `t_tc_rx`, add rising-edge
   asymmetry (`a_sic_rx` / `a_fast_rx`), then after `t_cc_tc_rx` → `RXD` at the input of the RXD synchronizer (§7.0) → `RX_CC`.
4. **Mode ↔ asymmetry:** SIC-mode asymmetry (`a_sic_*`) applies in SIC; FAST-mode asymmetry (`a_fast_*`)
   applies in FAST_TX / FAST_RX.

### 10.6 Differential bus level (Vdiff, display only)
The simulation uses the digital wired-AND (§10.5). For display, the bus level at each node is additionally
derived as a differential level (`sim_vdiff.js`):
- **Driver state** of a transceiver (bus time, at its own bus pins): high ohmic (FAST_RX), recessive (SIC, `1`),
  active recessive (SIC, §10.5), dominant (SIC, `0`), `level_0` / `level_1` (FAST_TX, `0` / `1`). It is recorded
  together with `TX_bus` (same edge times incl. `t_tc_tx` and asymmetry), so `Vdiff` changes exactly with `TX_bus`;
  a mode change without level change (e.g. dominant → `level_0` when entering FAST_TX) takes effect when the
  transceiver drives the bus in the new mode.
- **Bus level at node i** = combination of its own driver state and the far one after `t_cable`:

  | own \ far | passive¹ | dominant | level_0 | level_1 |
  |---|---|---|---|---|
  | passive¹ | recessive | dominant | level_0 | level_1 |
  | dominant | dominant | dominant | dominant | **undetermined** |
  | level_0 | level_0 | dominant | level_0 | **undetermined** |
  | level_1 | level_1 | **undetermined** | **undetermined** | level_1 |

  ¹ passive = high ohmic, recessive or active recessive (active recessive + FAST level → FAST level;
  active recessive + dominant → dominant).
- **Undetermined** intervals are passed on through the RX path for display (not used by the simulation):
  `RXD_TC` = bus + `t_tc_rx`, `RX_syn` = `RXD_TC` + `t_cc_tc_rx`, `RX_CC` = through the synchronizer
  (start / end moved to the clock edge at which a change would appear on `RX_CC`; intervals without such a
  clock edge disappear). The waveforms themselves keep the wired-AND value.
- **Edges:** the sloped edges of `Vdiff` (`vdiffEdgeNs`, §13.2) are drawn only; the simulation works with
  infinitely steep edges (wired-AND, §10.5). `Vdiff` is never evaluated by the simulation.

### 10.7 Wake-up pattern (WUP) detection (display only)
Model of the bus wake-up detection WUP4 (ISO 11898-2, Figure A.16 / A.17, timings Table A.16) in `sim_tc_wup.js`.
It is evaluated after the simulation and has **no effect** on the simulation.
- **Input:** digital bus level at the node = wired-AND of its own `TX_bus` and the far `TX_bus` after `t_cable`
  (= `RXD_TC` without `t_tc_rx` and asymmetry).
- **Filter:** a level counts when it lasts **continuously longer than `t_filter`**; every bus edge restarts the
  `t_filter` timer. The transition takes place `t_filter` after the start of the level.
- **States** (band "TC WUP state"):
  | State | Transition |
  |---|---|
  | `wait` (6, start state) | recessive > `t_filter` → `INI`. The `t_filter` timer starts on entering the state (also at t = 0), no edge needed. |
  | `INI` (1) | dominant > `t_filter` → `A`; `t_wake` starts |
  | `A` (2) | recessive > `t_filter` → `B`; `t_wake` expired → `wait` |
  | `B` (3) | dominant > `t_filter` → `C`; `t_wake` expired → `wait` |
  | `C` (4) | recessive > `t_filter` → `D`; `t_wake` expired → `wait` |
  | `D` (5) | WUP detected; the state is never left |
- **Mode** (band "TC mode"): `low-power` until `D` is reached, then `WUP detected` for `t_flag`, then
  `wake flagged` (`t_flag` = 0: directly `wake flagged`).
- `t_wake` (≥ 800 µs) is much longer than a simulated frame, so its expiry is normally not visible.

---

## 11. Cable Model

Pure delay block: `t_cable` applied **only** to the signal propagating from one node's transceiver to the
other node's transceiver (both directions). A node sees its own bus output without `t_cable`.

---

## 12. Simulation Engine (clocked co-simulation)

1. Build each node's bit sequence from its frame config (fields, stuff bits, configured CRCs, ACK, EOF).
2. Each node starts its Idle bit at t = 0 or after its idle phase (`txStartDelay`), its SOF follows the Idle bit (§7.1.1).
3. **Clocked co-simulation:** the RXD synchronizer, BTL, BSP and PWM encoder of each node tick on the node's **own clock**
   (period `1 / (clk · (1 + df))`). Clock ticks of both nodes are processed in **global time order**.
   Transceiver, channel and bus are not clocked; they run **online** on the edges produced so far:
   - `TX_CC` (NRZ or PWM) is emitted at the clock ticks,
   - the transceiver processes `TXD` edges and its timeouts (preselection, FAST → SIC) in time order and
     produces `TX_bus` (delays + asymmetry + PWM decode),
   - `RXD` of a node is evaluated from its own `TX_bus` and the far `TX_bus` (after `t_cable`), plus
     `t_tc_rx`, rising-edge asymmetry and `t_cc_tc_rx`.
   All paths have a positive delay, so every `RXD` sample only depends on already computed signals.
4. Per node and tq: edge detection and synchronization (§7.1.1); at the SP: sampling, arbitration, ACK and
   error decisions in the BSP (online). The loser of arbitration continues as receiver of the other node's frame.
5. Stop a node on error (freeze, drives recessive) or at the end of EOF.
6. Emit, per node: an ordered **trace** (hierarchy rows with time spans) and three **waveform** signals
   (level/time edge lists). Hand off to `sim_draw.js`.

---

## 13. Visualization (Slide 2)

Rendered as a single SVG containing one block per node, stacked. Shared horizontal time axis across
all node blocks, so all nodes scroll together. The node headlines and row names are drawn in a separate,
fixed label column to the left of the scrolling SVG, so they stay in place while scrolling.
The names of the waveforms (`TX_CC`, `TX_bus`, `RX_CC`) are badges in the waveform color, matching the probes in the
Setup; each has the same tooltip as its probe. The optional CAN clock row (§13.2) has a plain row name.

**Row layout (vertical):**
- Bands: height `rowHeightBand`, directly adjacent to each other.
- Waveforms: row height `rowHeightWave`, 8 px gap between two waveform rows; 6 px gap between a band and the first
  waveform row and between the last waveform row and the next band (same distance above and below the waveforms).
- **Separator lines** (`rowLineNameSeparator`) are drawn between the row names, **in the label column only**.
  Next to a band the line lies exactly on the band edge; between two waveform rows it lies in the middle of the gap.

### 13.1 Per-node hierarchical trace (7 levels)
1. **Role:** transmitter / receiver / idle (a node before the SP of its Idle bit).
2. **Phase:** arbitration phase / data phase.
3. **Field:** Idle (the Idle bit before the SOF, §7.1.1) and the frame fields as used in the Frame Generator (`frame/frame_definitions.js`):
   SOF, Arbitration field, Control field, Data field, CRC field, ACK field, EOF.
4. **SubField:** the sub-field name (e.g. Priority ID, ADS, SDT, DLC, AF, Byte0, FCRC, FCP, DAS); for
   single-bit elements (e.g. RRS, IDE, SEC, ACK slot) the bit name (then visible twice, intended).
   Row name is user-configurable (`rowNames.subField`).
5. **Bit:** bit name (e.g. SOF, ID28 …, DLC bits, …).
6. **Bit phase:** SyncSeg, PropSeg, PhaseSeg1, PhaseSeg2 drawn as **discreet** light-grey bands
   (four different, user-configurable shades); PhaseSeg1/PhaseSeg2 that were **lengthened or shortened by a
   synchronization** are drawn in a separate color (`syncPhaseSegColor`);
   **SP drawn as a red vertical line** from the Bit phase row (including) down to `RX_CC` (including).
7. **Phase error:** phase error (PE) of the node's synchronizing edges, directly below the Bit phase row,
   see §13.1a.

**Band colors (same values as in the Frame Generator, `frame/frame_draw.js`; defined locally in `sim_config.js`):**
- **Phase:** arbitration / data phase colors (`arbPhase`, `dataPhase`).
- **Field:** each field has a color pair `[a, b]`; the Field band uses `a`.
- **SubField:** subfields within a field alternate `a, b, a, b, …`.
- **Bit:** same background as its subfield (stuff bits and error bits keep their own colors).
- All of these are drawn with a configurable fill opacity (`colors.frameOpacity`).

Row labels are drawn left of the rows. Span labels are aligned per row: **Role** and **Phase** left-aligned at
the span start; **Field**, **SubField**, **Bit** and **Bit phase** centered; transceiver rows centered, but
left-aligned for spans wider than 300 px. Labels that do not fit their span are omitted.

### 13.1a Phase error band
- The band and the phase error readout of the cursor (§13.7) are only shown when the check box
  **"Phase Error"** (button row, after "SIC active recessive") is checked; default off.
- **Synchronizing edge:** a recessive→dominant edge on `RX_CC` that the BTL uses for a hard sync or a
  resynchronization (§7.1.1), including an edge in the SyncSeg (`e = 0`). Edges that are ignored (previous SP
  sampled dominant, second edge between two SPs, late edge while sending dominant, transmitter in the data
  phase) are not shown.
- **Phase error** (ISO 11898-1 sign, edge time on `RX_CC` in ns, i.e. at a clock edge of the node):
  - late edge (after the SyncSeg, before the SP): `PE = edge − right end of the SyncSeg` > 0;
  - early edge (after the SP): `PE = edge − nominal end of the bit` (= left end of the next SyncSeg) < 0;
  - edge in the SyncSeg: `PE = 0`.
  With these references `|PE| > SJW` is exactly the case in which the BTL cannot correct the full phase error.
- **Drawing:** only the PE interval (between the edge and its reference) is colored, so its width is the PE.
  Positive PE red, negative PE green; **light** if `|PE| ≤ SJW`, **dark** if `|PE| > SJW`. SJW is the
  arbitration SJW in the arbitration phase and the data SJW in the data phase (phase of the bit in which the
  edge is seen). A **hard sync** edge (SOF, ADS, DAS …) is always light. `PE = 0` draws nothing.
- **No sync:** the bits of a transmitter in the data phase (DH1 … FCP0) are light gray with the text "no sync".
- Colors (`pePosLight`, `pePosDark`, `peNegLight`, `peNegDark`, `peNoSync`), text (`noSyncText`) and row name
  (`rowNames.phaseError`) are configurable (§6.6).

### 13.2 Waveforms (all digital, top→bottom)
- **CAN clock** — the node clock (incl. `df`, period `clkPer`), only shown when the check box **"CAN clock"**
  (button row, after "Phase Error") is checked; default off. Row directly above `TX_CC`, same row height and
  amplitude as the other waveforms (`rowHeightWave`, `waveAmplitude`).
  - 50 % duty cycle; the **rising edge** is at `t = k · clkPer` (k = 0, 1, …), i.e. at the clock edges at which
    the BTL and the RXD synchronizer (§7.0) work.
  - If one clock period is narrower than `canClockMinPeriodPx` (current zoom), the clock is drawn as a filled
    rectangle over the amplitude (color `canClockColor`, fill opacity `canClockFillOpacity`) instead of single periods.
  - The row name (`rowNames.canClock`, "CAN clock") is plain text like the band names (no badge); its tooltip
    (`canClockTooltip`) shows the clock frequency incl. `df`.
  - The waveform is always drawn over the whole frame (no restriction to the visible range).
- Only the probes selected in the Setup (§6, "⚙ Probes") are shown, in this order (TX path → bus → RX path).
  Colors: TX (`tx_cc`) for `TX_CC` / `TXD_TC`, bus (`tx_bus`) for `TX_bus` / `Vdiff`, RX (`rx_cc`) for
  `RXD_TC` / `RX_syn` / `RX_CC`. Badges get wider for long names; the name is left aligned in the badge.
- `TX_CC` — controller output (PWM symbols from ADH to FCP0; NRZ otherwise).
- `TXD_TC` — TXD at the transceiver input (`TX_CC` + `t_cc_tc_tx`).
- `TX_bus` — transceiver output on the bus (digital value of what is normally differential). The
  **high-ohmic state** (FAST_RX, §10.5) is drawn as a dashed line in the middle between `0` and `1`
  (`hiZLine`, color of `TX_bus`), connected to the levels before and after by short vertical lines.
- `Vdiff` — bus level at this node (§10.6), 4 levels equally spaced from top to bottom: dominant, `level_0`,
  recessive, `level_1`. Small level labels (`vdiffLevelNames`: dom, level_0, rec, level_1; font size
  `fontSize.vdiffLevel`) right aligned at the right edge of the label column. Edges are drawn as ramps like an analog
  signal: every edge takes `vdiffEdgeNs` (same duration for all level steps), starting at the edge time; an edge that
  starts before the previous one is finished starts from the level reached so far. Signal height `waveAmplitudeBus`; row height = `waveAmplitudeBus` + the same top/bottom
  margin as the other waveforms (`rowHeightWave − waveAmplitude`).
- `RXD_TC` — RXD at the transceiver output (before `t_cc_tc_rx`).
- `RX_syn` — RXD at the input of the synchronizer (after `t_cc_tc_rx`).
- `RX_CC` — what the controller sees (output of the synchronizer).
- **Undetermined** bus level (§10.6): rectangle over the amplitude (`busUndefinedColor`, `busUndefinedOpacity`) on
  `Vdiff`, `RXD_TC`, `RX_syn` and `RX_CC`; on `Vdiff` the line is drawn at the recessive level.
- **Active recessive** phases (§10.5) are shown as a semi-transparent red background (`tcActiveRecessiveColor`,
  `tcActiveRecessiveOpacity`, height of the waveform) when "SIC active recessive" is checked (default off);
  not on `TX_CC` / `TXD_TC`:
  - `TX_bus`: the node's own phases;
  - `Vdiff`: the own phases and the far node's phases after `t_cable`;
  - `RXD_TC`: the own phases and the far node's phases (after `t_cable`), both shifted by the own `t_tc_rx`;
    the start (a rising edge) additionally gets the RX asymmetry (`a_sic_rx` / `a_fast_rx`), so it is aligned with
    the rising edge on RXD; overlapping phases of both nodes appear darker;
  - `RX_syn`: as `RXD_TC`, shifted by `t_cc_tc_rx`;
  - `RX_CC`: as `RX_syn`, through the synchronizer.

Waveforms are drawn without background fill and without a bounding box.

### 13.3 Style
- Similar to Frame Generator "real arb/data bit ratio" figures, **not identical**.
- Bit widths proportional to real bit times (arb bits much wider than data bits).
- Bit-phase bands use subtle shading (opacity), not strong colors; SP line is red.
- Bit length of data bit shall be 100 pixels (default value, configurable in user settings). The arbitration bit length shall be proportionally wider according to the real bit time ratio.

### 13.4 Error-state display
- When a node detects an error, its **phase (arb/data) trace line shows the text "error detected"**
  at that point; the node is **not updated further** (waveforms stop/stay recessive afterwards).

### 13.5 Transceiver state display
- Each node's transceiver **state** (SIC / FAST_TX / FAST_RX) is visualized over time (row "TC state").
- Below it, row **"TC preselect"** shows the FAST mode preselected by the `tselect` timer (FAST_TX / FAST_RX,
  colors `tcPreFastTx` / `tcPreFastRx`, same as the state colors); it starts with the default preselection FAST_RX.
- Both rows are only shown when the check box **"Transceiver state"** (button row, after "CAN clock") is checked;
  default on. When unchecked, the node block ends at the bottom of the `RX_CC` row.
- Below them, rows **"TC WUP state"** (`wait`, `INI`, `A`, `B`, `C`, `D`; colors `tcWupWait`, `tcWupIni`, `tcWupA`, `tcWupB`, `tcWupC`, `tcWupD`)
  and **"TC mode"** (`low-power`, `WUP detected`, `wake flagged`; colors `tcModeLowPower`, `tcModeWupDetected`,
  `tcModeWakeFlagged`) show the WUP detection (§10.7). Both rows are only shown when the check box
  **"Transceiver WUP detection"** (after "Transceiver state") is checked; default off, independent of "Transceiver state".

### 13.6 Horizontal scaling / zoom
- The **full frame** is shown by default (fitted to the visible width on page load); the user can **scroll left/right** (as in the Frame Generator view).
- **Mouse wheel** over the figure scrolls horizontally (Shift + wheel too); outside the figure the page
  scrolls normally.
- **Zoom** re-draws the figure with a new time scale (pixel width of a data bit) from the last simulation
  result (no re-simulation), so text and line widths stay sharp:
  - **Ctrl + wheel** over the figure zooms around the mouse position (the time under the cursor stays in place);
  - buttons **− / +** zoom around the center of the visible area; **Fit** shows the whole frame;
  - zoom step, min/max data bit width and wheel scroll speed are configurable (§6.6).
- Zoom level and pinned markers are kept when the simulation is re-run.

### 13.7 Markers
- A **vertical cursor line** follows the mouse through the whole figure (all nodes). It is an HTML overlay,
  not part of the SVG. A readout shows the time at the cursor (ns) and the distance Δ to the last pinned marker.
- **Click** pins a marker at the cursor position; clicking near an existing pinned marker removes it.
  Each pinned marker shows its letter, its time (`A: 123456.3 ns`) and Δ to the previous (in time) pinned marker.
- **Letters** A, B, C … (after Z: AA, AB …) are assigned in the order in which the markers are pinned, not in time
  order. Removing a marker does not rename the others; the next new marker gets the first free letter. Pinned markers persist across re-runs
  and are part of the share link (§6.8).
- The Δ value is shown **bold on a second line** below the time.
- **Phase error readout:** only the cursor line (not the pinned markers) shows, for each node just below its Phase error band,
  the PE of the node's **next synchronizing edge** (§13.1a): `PE = -19.2 ns`, on a second line
  `SJW = 18.8 ns` and on a third line `PE/SJW = -1.02` (for a hard sync edge only a second line: `hard sync`). Nothing is shown in "no sync" bits,
  before a "no sync" region ends, or when no synchronizing edge follows.
- Marker style is configurable (§6.6).

---

*End of specification.*
