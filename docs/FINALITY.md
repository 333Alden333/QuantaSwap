# Finality policy

Status: specification. Sections marked **implemented** describe code in this
repository today. Sections marked **required** are preconditions for lifting the
real-value NO-GO, and are not implemented yet. Issue #47 names a reviewed
finality policy as one of the two gates alongside an independent contract audit.

Scope: when each side of a swap may act on what it reads from the other chain,
what the timelocks have to be for those reads to stay safe, and what the
observation source is per chain.

## 1. Why finality is a settlement parameter

An HTLC is atomic against a static view of both chains. It is not atomic against
a chain that reorganises. Three distinct exposures follow from that.

- **Acting on a lock that disappears.** The responder funds its leg because it
  read the initiator lock. If that lock is reorganised out, the responder has
  funded a swap whose counter-leg does not exist. The responder recovers only at
  its own timeout, and only if it never revealed anything.
- **Revealing against a lock that disappears.** The initiator reveals the
  preimage by claiming the responder leg. If the responder lock is reorganised
  out, the secret is public and the initiator's own leg is claimable by the
  counterparty. This is the loss case, and it is why a reveal needs a stronger
  observation than a lock does.
- **A reveal that itself disappears.** The initiator's claim lands, the
  responder reads the preimage and claims the initiator leg. The claim on the
  responder leg is then reorganised out. Unless the initiator re-submits before
  the responder-leg timeout, the responder refunds that leg and keeps both
  sides. The initiator therefore has to reveal early enough to survive a reorg
  of its own claim and re-submit.

The third exposure is the one that sets the margin between the reveal and the
responder timeout. It is unaffected by HTLCv3: v3 changes what happens when a
payout cannot be delivered, and a claim that ends in a credit has revealed the
preimage exactly as a claim that paid directly.

## 2. What is implemented today

### 2.1 Observation depth

| Actor | Leg | Depth source | Value |
|---|---|---|---|
| Browser client | Ethereum | `head - confirmations` numeric block tag | `confirmations = 0` (`frontend/src/config.ts:39`) |
| Browser client | QRL | `head - confirmations` numeric block tag | `confirmations = 0` (`frontend/src/config.ts:24`) |
| Reference maker | responder leg | `head - MM_CONFIRMATIONS` numeric block tag | default `3` (`marketmaker/src/config.ts:250`) |
| Reference maker | initiator leg | `latest` | no depth |

Depth is computed as `max(0, head - confirmations)` and passed as a hexadecimal
block number (`frontend/src/lib/htlc.ts:134-151`,
`marketmaker/src/htlc.ts:218-227`). The browser's `confirmations = 0` reads the
head block itself, which is a deliberate testnet-speed choice recorded in the
source comment and in `docs/ARCHITECTURE.md` section 7.

There is no use of the `finalized` or `safe` block tag anywhere in
`frontend/src`, `marketmaker/src` or `server/src`. There is no beacon-chain or
consensus-layer query of any kind, no slot or epoch arithmetic, and no
finality-checkpoint poll. Finality is approximated entirely by `head - N`.

### 2.2 What each decision is gated on

Browser (`frontend/src/lib/swapMachine.ts`):

- Responder lock (`:281-289`) requires the initiator lock Open in the depth
  snapshot, with token, recipient and amount verified against that snapshot
  (`:188-197`), and the initiator timeout at least `CLAIM_MARGIN_S` beyond the
  responder timeout.
- Secret reveal (`:308-317`) requires the responder lock Open in the depth
  snapshot, verified the same way (`:209-218`), plus the own leg still Open.
- Claim of the initiator leg after a reveal (`:335-341`) requires no depth at
  all, which is correct: the preimage stays valid whatever that chain does.
- A failed depth read is omitted from the snapshot it would have filled
  (`frontend/src/components/SwapFlow.tsx:120-141`), so a gate that needs it
  cannot pass. It is not a full fail-closed, though: the refresh keeps the
  previous `confirmedLegs` value when the head read itself fails
  (`SwapFlow.tsx:126-129`), so a gate can act on the last good snapshot rather
  than on nothing. Dropping stale snapshots on any read failure belongs with the
  integration work in section 3, alongside pinning the block hash.

Reference maker (`marketmaker/src/policy.ts`):

- Claim, meaning the reveal (`:261-275`), requires the responder lock Open in
  the depth-3 snapshot with token, recipient and amount matching, and
  `now < rConfirmed.timeout - MM_CLAIM_SAFETY_S` against the timeout actually
  on chain, plus the same margin against the announced T2.
- Sponsored claim of its own initiator lock (`:285-297`) requires its own
  reveal visible at depth 3 as Claimed, and `now < iState.timeout -
  sponsorMarginS` where `sponsorMarginS = ceil(MM_TX_TIMEOUT_MS / 1000) + 60`,
  which is 240 s at defaults (`marketmaker/src/index.ts:600`).
- Its own lock (`:304-314`) requires no chain observation at all. It is gated on
  book status, a persisted authenticated FillV2 acknowledgement,
  `MM_LOCK_GRACE_S` (30 s) and `now < t2 - MM_CLAIM_SAFETY_S`.
- Refund (`:318-324`) uses the announced `t1`, while the browser refunds on the
  on-chain timeout (`swapMachine.ts:356-359`). The browser's claim gate at
  `swapMachine.ts:335-341` reads the on-chain timeout too.

Neither client records the block hash of the depth snapshot it read, so a reorg
between two polls is invisible to both.

### 2.3 Timelocks and margins in force

| Parameter | Value | Source |
|---|---|---|
| Responder window T2 | 3600 s | `MM_RESPONDER_WINDOW_S` (`marketmaker/src/config.ts:258`), `RESPONDER_TIMEOUT_S` (`frontend/src/config.ts:72`) |
| Initiator window T1 | 7200 s | `MM_INITIATOR_WINDOW_S` (`:257`), `INITIATOR_TIMEOUT_S` (`frontend/src/config.ts:71`) |
| Prelock listing T1 | 172800 s | `PRELOCK_INITIATOR_TIMEOUT_S` (`frontend/src/config.ts:168`) |
| Claim safety margin | 600 s | `MM_CLAIM_SAFETY_S` (`:255`) |
| Browser claim margin | 1800 s | `CLAIM_MARGIN_S` (`frontend/src/config.ts:163`) |
| Sponsor margin | 240 s derived | `marketmaker/src/index.ts:600` |
| Maker tick | 15 s | `MM_TICK_MS` (`:251`) |
| Own-transaction confirmation wait | 1 block, 180 s cap | `marketmaker/src/chains.ts:92,112` |
| Minimum takeable runway | 9000 s | `MIN_TAKEABLE_RUNWAY_S` (`frontend/src/config.ts:174`, `server/src/store.ts:273`) |

Ordering is enforced server-side at announce: the responder timeout must be more
than 600 s out, and `initiatorTimeout - now >= 2 * (responderTimeout - now)`
(`server/src/store.ts:2913-2919`). Signed orders bound the windows to
`MAX_RESPONDER_WINDOW_S = 7200` and `MAX_INITIATOR_WINDOW_S = 14400`
(`server/src/order-signing.ts:248-259`), so the values required in section 3 fit
inside the existing wire limits without a protocol change.

`config/protocol-v2.json` carries chain identity only. It has no confirmation,
timeout or finality field.

### 2.4 Claim preflight

Every secret-bearing claim is simulated from the real sender at `latest`
immediately before submission, and is not broadcast on any simulation error
(`frontend/src/lib/legSender.ts:88-160`, `marketmaker/src/htlc.ts:125-172`).
That mitigation covers payout failure. It reads the head block and closes
nothing about reorgs. HTLCv3 makes the payout-failure case
structurally safe, and the preflight remains useful as an early warning.

## 3. Required policy for real value

### 3.1 Per-chain finality source

**Ethereum.** Read the `finalized` block tag, and use the block it names as the
observation point for every gate that today uses `head - N`. Justification: the
`finalized` tag is the consensus-layer finalized checkpoint, which cannot be
reverted without breaking finality and slashing at least one third of the stake.
Nominal latency is two epochs, 64 slots, about 12.8 minutes; treat 15 minutes as
the planning figure. Ethereum can stop finalizing during an inactivity leak, in
which case the tag stops advancing and latency becomes unbounded.

**QRL v3.** QRL v3 runs a Gasper-style beacon chain, so the same notion exists.
Read the finalized checkpoint from the consensus client
(`/eth/v1/beacon/states/head/finality_checkpoints` on the beacon API) and map it
to an execution block, or, where only the execution RPC is reachable, use a
depth equal to `2 * slots_per_epoch + 1 epoch of slack` converted to blocks. The
slot time and epoch length of the target QRL network have to be measured on that
network and recorded here before this policy is signed off; they are not assumed
in this document. The mapping has to be verified against the deployed node
on that network. Ethereum's parameters do not carry over.

**Both chains.** Pin the block hash of every finality-gated read and re-verify it
on the next poll. A snapshot whose hash changed is a reorg of the observation
point and has to invalidate every decision derived from it. Neither client does
this today.

**Circuit breaker.** If the finalized checkpoint on either chain has not
advanced for longer than one planning-figure finality interval, stop opening new
swaps and stop revealing secrets, and let in-flight swaps run to their timeouts.
Fail closed, exactly as the depth reads already do when an RPC call fails.

### 3.2 What the maker must wait for before revealing

Ordered, with no step skippable:

1. Its own leg is locked and that lock is finalized on its own chain.
2. The counterparty lock is finalized on the counterparty chain.
3. The finalized record matches the expected token, recipient, amount and
   timeout, all read from the finalized snapshot and not from the order book.
4. The on-chain timeout of the counterparty lock leaves at least
   `Final(responder leg) + Retry(responder leg)` before it expires, so a reorg
   of the reveal still leaves room for one re-submission.
5. The finalized checkpoints on both chains are advancing.

Step 4 replaces `MM_CLAIM_SAFETY_S = 600` with a value derived from measured
finality.

### 3.3 The claim cutoff is a hard client invariant

`claim` closes at `timeout` in the contract, and that cutoff is deliberate:
overlapping the claim and refund windows would create a worse ambiguity. The
consequence is that a claim which is broadcast in good time and mines at or after
the timeout reverts with its preimage already public and the swap still Open.
That is the same loss shape as issue #47, produced by inclusion latency instead
of by a payout, and HTLCv3 cannot remove it. It is recorded as A14 in
`docs/audit/HTLCV3_SCOPE.md`.

So it is a client invariant, and it is not optional:

> Never broadcast a claim inside `Final(leg) + Retry(leg)` of that leg's
> on-chain timeout. Treat the margin as a refusal: a client inside it must
> abandon the claim and fall back to the refund path.

The knobs that carry this today are `MM_CLAIM_SAFETY_S` (600 s, checked against
the on-chain timeout and the announced T2 in `marketmaker/src/policy.ts:261-275`),
the browser's `CLAIM_MARGIN_S` (1800 s, `frontend/src/config.ts:163`, applied to
the taker's pre-lock check and the maker's pre-reveal check in
`frontend/src/lib/swapMachine.ts:188-218`), and the sponsor margin
(240 s derived, `marketmaker/src/index.ts`). Section 3.4 sizes all three from
measured finality.

Both structural gaps are closed, and what is left is the sizing:

- **Implemented.** The browser's own claim step carries the same margin as its
  pre-reveal check, read from the escrow's own on-chain timeout
  (`claimCutoffBlocked` in `frontend/src/lib/swapMachine.ts`), and the step
  reports the refusal so the user is pointed at the refund path.
- **Implemented.** The margin is re-checked at broadcast as well as when a
  settlement is composed. The browser claim sender takes a guard that runs
  after the preflight simulation and immediately before submission and reads
  the escrow's timeout again (`frontend/src/lib/legSender.ts`); the maker and
  the scripted taker pass a `ClaimCutoff` to `submitPreflightedClaim`
  (`marketmaker/src/htlc.ts`), which re-reads the record and fails closed. A
  read that cannot complete fails the claim, because an unknown deadline is
  not a safe one.
- **Still required.** All three margins are configuration constants, not
  values derived from measured finality. Section 3.4 sizes them.

### 3.4 Timelock ordering and margins

Notation, per chain X: `Incl(X)` is the worst-case inclusion time for a
fee-competitive transaction, `Final(X)` is the worst-case time from inclusion to
finalized, `Retry(X)` is the budget for one re-submission after a reorg.

Measured from the match, with I the initiator leg and R the responder leg:

```
T2 >= Incl(I) + Final(I)        # responder waits for the initiator lock
    + Incl(R) + Final(R)        # responder locks, initiator waits for it
    + Incl(R)                   # initiator reveals
    + Final(R) + Retry(R)       # the reveal survives a reorg, or is re-sent
    + slack

T1 >= T2 - Final(R) - Retry(R)  # latest safe reveal
    + Incl(I)                   # responder claims the initiator leg
    + Final(I) + Retry(I)
    + slack
```

The existing `T1 >= 2 * T2` rule satisfies the second inequality whenever
`Final(I) + Retry(I) + Incl(I)` is well under `T2`, and it stays the enforced
form because it is simple to check on the wire. The first inequality is the one
that today's 3600 s responder window does not satisfy under real finality.

Planning figures with Ethereum as the initiator leg and QRL as the responder
leg, `Final(ETH) = 15 min`, `Incl(ETH) = 5 min`, `Retry(ETH) = 5 min`,
`Final(QRL) = 10 min` pending measurement, `Incl(QRL) = 2 min`,
`Retry(QRL) = 5 min`, slack 10 min:

| Parameter | Today | Required | Note |
|---|---|---|---|
| Responder window T2 | 3600 s | **5400 s** (90 min) | computed minimum 59 min, rounded up |
| Initiator window T1 | 7200 s | **10800 s** (180 min) | keeps `T1 >= 2 * T2` |
| Claim safety margin | 600 s | **1200 s** | `Final(R) + Retry(R)` |
| Sponsor margin | 240 s | **1200 s** | `Final(I) + Retry(I)` |
| Minimum takeable runway | 9000 s | **12600 s** | `2 * T2 + claim margin` |
| Prelock listing T1 | 172800 s | unchanged | already far above the floor |

Both required windows stay inside the signed-order bounds in section 2.3, so
this is a parameter change and not a wire change. Swapping the direction, with
QRL as the initiator leg, changes which `Final` appears where; the formula is
symmetric and has to be evaluated per direction.

### 3.5 Sponsored claims

A sponsored claim is a third party submitting the claim so the recipient needs
no gas on the paying chain. Two margins apply.

- The sponsor may only submit after the reveal it depends on is finalized on the
  chain where it was revealed. The reference maker already requires its own
  reveal at depth before sponsoring (`policy.ts:285-297`); depth becomes
  finality.
- The sponsored claim has to be included and finalized before the paying leg's
  on-chain timeout, so the margin is `Final(paying leg) + Retry(paying leg)`,
  which is the 1200 s figure above. The current 240 s comes from the
  transaction timeout and tracks nothing about finality.

HTLCv3 adds one consideration specific to sponsorship. If the delivery defers to
a credit, a recipient without gas on that chain cannot withdraw it. A sponsor
therefore submits the claim with
`estimateGas + DELIVERY_GAS_LIMIT + DELIVERY_GAS_RESERVE` as documented in
`contracts/hyperion/HTLCv3.hyp`, so a payout that can be delivered is delivered.
If one defers anyway, the sponsor completes it with `pushCredit(token, account)`,
which is permissionless and can only pay the credited account, so the recipient
still spends no gas and still keeps the destination the fund owner chose.

### 3.6 Observation of credits

An indexer or UI that reports a deferred payout from a `PayoutCredited` event
has to apply the same finality rule it applies to a claim. A credit read at the
head block can be reorganised out together with the claim that created it.
Withdrawing a credit is a single-chain action and needs no cross-chain finality
of its own.

### 3.7 Base as the EVM leg

Measured from this repository's host against the public endpoints
(`sepolia.base.org`, `mainnet.base.org`), sampling `latest`, `safe` and
`finalized`: a 35-minute run on 2026-12-08 (20 s interval), and a 24-hour run
from 2026-12-09 20:04 UTC to 2026-12-10 20:04 UTC (30 s interval, about 2,620
samples per network). The 24-hour run lost 51 minutes (2026-12-09 20:28 to 21:19
UTC) to a local network outage, failing on both networks at once, so it covers
23.1 hours. The raw samples and the script are kept outside this repository with
the measurement notes.

| Quantity | Base Sepolia | Base mainnet |
|---|---|---|
| Block time | 0.2 s (Denim upgrade, 2026-11-05) | 0.2 s |
| `finalized` lag behind `latest`, 24 h | p50 19.3 min, p99 31.6 min, max 42.2 min | p50 17.0 min, p99 31.1 min, max 32.8 min |
| Share of samples with lag over 30 min | 1.1 % | 1.6 % |
| `finalized` advances | every ~6.4 min (one L1 epoch), median ~1,960 blocks per step | the same |
| `safe` lag (batch on L1, not yet L1-final), 24 h | p50 112 s, max 325 s | p50 34 s, max 82 s |
| Inclusion under load (2026-12-09, 110 transactions) | 110/110 in 2 to 19 blocks, at most 3.8 s | not measured (needs funds) |
| Longest halt on record | | 116 min (block production outage, 2026-06-25), 20 min the next day |

Notes on the 24-hour figures:

- The Sepolia maximum is real. On 2026-12-10 from 13:42 UTC `finalized` stood
  still for about 12 minutes and then advanced 11,703 blocks (39 min of blocks)
  in one step. Lag over 30 min came in two such spells, the longest 12 minutes.
- The public mainnet endpoint is load balanced, and 9 times in 24 hours a
  single response came from a backend whose `finalized` was up to 3,822 blocks
  (13 min) behind the previous response; the next response was current again.
  Those readings are excluded above (lag computed against the highest
  `finalized` seen so far); with them the raw mainnet maximum is 45.1 min. A
  client must never let `finalized` go backwards (keep the highest value seen,
  and pin hashes as in section 3.1), or a stale backend looks like a finality
  stall and trips the circuit breaker.
- Time from a block's appearance to its finalization (the `Final` of section
  3.4, as opposed to the lag at a random instant) had the same worst case:
  42.2 min on Sepolia, 33.2 min on mainnet.

What this fixes for the policy:

- **Finality source.** Gate on the `finalized` tag, exactly as for Ethereum.
  `safe` only means the batch is on L1, and an L1 reorg can still drop it;
  the sequencer's own head is a promise, not settlement. Do not use Base's
  fast blocks to shorten a gate.
- **Planning figures.** `Final(Base) = 45 min` (42.2 min worst observed over
  24 h, on Sepolia, plus margin; the 30 min derived from the 35-minute run was
  exceeded in about 1 % of samples), `Incl(Base) = 2 min`,
  `Retry(Base) = 5 min`. Base finality is slower than Ethereum's, because it
  waits for L1 finality and then for the next batch to be finalized.
- **Halt detection.** A halted Base accepts no transaction at all, neither a
  claim nor a refund, and `eth_sendRawTransaction` fails. Extend the
  circuit breaker of section 3.1 to the head: if the `latest` block timestamp
  is more than 60 s old, stop opening swaps and stop revealing on either leg.
  The `finalized` stall rule stays as written, with the 45 min figure.

Section 3.4 per direction, with the QRL figures of section 3.4 (pending
measurement on Testnet V3) and 10 min slack:

| | Base initiator, QRL responder | QRL initiator, Base responder |
|---|---|---|
| T2 minimum | 86 min | 121 min |
| T1 minimum from the formula | 133 min | 98 min |
| `Final(R) + Retry(R)` (claim margin) | 15 min | 50 min |
| `Final(I) + Retry(I)` (sponsor margin) | 50 min | 15 min |

The QRL-initiator T2 minimum is one minute over the signed-order bound
`MAX_RESPONDER_WINDOW_S = 7200` (section 2.3). With 9 min of slack instead of
10 it is exactly 7200 s. So the Base pair runs at both wire maxima:

| Parameter | Ethereum pair (3.4) | Base pair | Note |
|---|---|---|---|
| Responder window T2 | 5400 s | **7200 s** | the wire maximum; 9 min slack in the QRL-initiator direction |
| Initiator window T1 | 10800 s | **14400 s** | the wire maximum, and `2 * T2` |
| Claim safety margin | 1200 s | **3000 s** | Base as the responder leg |
| Sponsor margin | 1200 s | **3000 s** | Base as the initiator leg |
| Minimum takeable runway | 12600 s | **17400 s** | `2 * T2 + claim margin` |

These still fit the signed-order bounds, so a Base pair is a parameter change,
not a wire change, but there is no headroom left. If QRL Testnet V3 measures
`Final(QRL)` above 10 min, or a longer Base run shows stalls past 45 min, the
Base pair needs larger wire bounds (a wire change), or upstream accepts a
smaller slack on Base.

**The halt.** The exposed party is the one who must claim on Base after the
secret is public on QRL: the responder claiming the Base initiator leg. A halt
that runs past the Base escrow's timeout leaves that claim unsendable while the
refund opens as soon as blocks resume. With T2 = 7200 s and T1 = 14400 s, the
time between the latest safe reveal (T2 - 15 min) and T1 is about 135 min,
19 min more than the 116 min halt of June 2026. That is covered, without a
margin for a longer halt; write a halt beyond about two hours down as a known
risk of the Base pair, next to A14.

Still to measure: `Final(QRL)` on QRL Testnet V3, inclusion under load on
mainnet, and a longer `finalized` window than 24 hours. They belong in the
sign-off with the QRL Testnet V3 figures.

### 3.8 Public Base RPC limits

Measured 2026-12-08, bounded (at most 50 concurrent requests for 15 s per
step, about 0.55 s round trip from this host):

| Endpoint | `eth_getLogs` range | Rate limit | Other reads |
|---|---|---|---|
| `sepolia.base.org` | 200 blocks (`-32614 eth_getLogs is limited to a 200 range`) | 25 requests/s per IP (`-32007`), hit at about 30 concurrent requests | `eth_blockNumber`, `eth_getCode` fine up to the rate limit |
| `mainnet.base.org` | refused at any range, from the first request (`-32011 request limit reached`) | | `eth_blockNumber`, `eth_getCode`, `eth_call`, `eth_getBlockByNumber` fine |

Consequences:

- The 5,000-block credit scans fail outright on the public Base Sepolia RPC.
  The Base profiles now default to 200 blocks (`ETH_LOG_CHUNK_BLOCKS` in the
  frontend, `defaultLogChunkBlocks` behind `MM_LOG_CHUNK_BLOCKS` and
  `TAKER_LOG_CHUNK_BLOCKS`).
- With 200 ms blocks, the day of `CREDIT_LOOKBACK_MARGIN_S` alone is 432,000
  blocks, 2,160 queries at 200 blocks: about 20 minutes sequentially, and at
  least 87 s even at the full rate limit. A first-time USDC recipient always
  takes the credit path (TAKERS.md), so this is the common case for USDC
  on Base, not an edge case.
- `mainnet.base.org` is load balanced across backends that are not always in
  sync: over 24 hours, 9 responses carried a `finalized` up to 13 min older
  than the response before (section 3.7). Reads of `finalized` must be
  monotonic on the client side.
- So the public endpoints are fine for chain reads and sends, and not usable
  for log scans. A Base deployment needs a logs endpoint without the cap:
  a provider plan, or an own node. Routing is already separate
  (`/rpc/base-sepolia-logs` in the frontend); the maker and taker read logs
  from `MM_ETH_RPC_URL` / `TAKER_ETH_RPC_URL`.
- Shortening the lookback margin for 200 ms chains (an hour of clock skew is
  still generous) would cut the scan by an order of magnitude. That is a
  change to upstream's reasoning in `getCreditedForSwap`, so it is proposed
  here and not made.

## 4. Implemented against required

| Item | Implemented | Required |
|---|---|---|
| Depth mechanism | `head - N` numeric tag | `finalized` tag (Ethereum), beacon finality checkpoint or measured epoch depth (QRL) |
| Browser depth | 0 on both legs | finality-gated on both legs |
| Maker depth | `MM_CONFIRMATIONS = 3`, applied to the responder leg only, with one knob whichever chain that leg is | a per-chain finality source, so the two legs stop sharing a number |
| Initiator-leg observation by the maker | `latest`, no depth (section 2.1) | finality-gated before its own reveal |
| Maker lock decision | no chain observation | initiator lock finalized before the responder funds |
| Reorg detection | none | block hash pinned and re-verified per poll |
| Non-finality handling | none | circuit breaker on a stalled finalized checkpoint |
| Claim margin | 600 s flat | derived from measured finality |
| Sponsor margin | 240 s derived from the tx timeout | derived from measured finality |
| Timelock ordering | `T1 >= 2 * T2`, enforced at announce | unchanged rule, larger windows |
| Claim cutoff margin | 600 s in the maker, 1800 s in the browser, applied at broadcast on every client (section 3.3) | one margin derived from measured finality |
| Refund trigger | announced `t1` in the maker, on-chain timeout in the browser | on-chain timeout everywhere |
| Timing policy location | code constants and maker env vars, duplicated in four files | one reviewed source both clients read |
| Payout-failure atomicity | HTLCv3 credit path, deployed and integrated in all three clients | unchanged |
| Credit observation | `creditOf` polled at the head by every client | the finality rule of section 3.6 applied to `PayoutCredited` and to credit reads |

## 5. Open questions

1. QRL v3 slot time and epoch length on the target network, and whether its
   beacon API exposes finality checkpoints in the standard shape. Both have to
   be measured and recorded before this policy is signed off.
2. Whether the QRL execution RPC can serve a `finalized` tag directly, which
   would remove the need for a beacon-API dependency in the clients.
3. Where the reviewed timing policy lives so both clients and the order book read
   one source. `config/protocol-v2.json` is the natural place and currently
   carries chain identity only.
4. Whether non-finality on Ethereum (or a Base halt, section 3.7) should also
   suspend refunds, or only new swaps and reveals. Suspending refunds is the conservative reading and it
   conflicts with letting in-flight swaps drain.
5. For a Base pair: the parameters sit at both signed-order maxima
   (T2 = 7200 s, T1 = 14400 s, section 3.7). Raise the wire bounds for headroom,
   or accept the trimmed slack; and the lookback margin on 200 ms chains
   (section 3.8).
