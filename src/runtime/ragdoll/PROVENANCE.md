This directory contains the pure resource-pack solver, scalar program compiler,
Molang expression parser/evaluator, and preview transform adapter from
MCSCPCB/Simple-Ragdoll, commit `0204dbeeea159a2d33eafe94d7e6852dcc16345c`.

The source was copied from the user's local `.sample/Simple-Ragdoll` checkout.
It is kept separate from Simple-Physics's UI and configuration adapter so the
numerical implementation and reference can be compared.

Local changes:

- `rig.js` and `core/model.mjs` accept signed source cube dimensions for
  collision generation and mass estimates. Centers retain the authored endpoint
  order; physical extents use `abs(size + 2 * inflate)`, matching Blockbench's
  cube geometry construction. Floating zero-thickness sheets remain excluded.

- Translation imports point to this directory's `lang/`.
- `core/api-contract.mjs` contains the reference API constants and part-name
  hash. Imports use this module instead of the behavior-pack source tree.
- The Simple-Physics adapter disables all optional script API features.
  Exported archives contain no JavaScript or behavior-pack dependency.
- `core/program.mjs` accepts compile-time input constants before API
  specialization (gravity vector and time scale). Sleep can be disabled,
  and angular speed participates in the sleep threshold.
- `rig.js`, `resources.js`, and `blockbench/overlay.js` supply the reference
  coordinate transforms, JSON/comment parsing, animation dependency traversal,
  and editor collider overlays. The overlay now also draws sphere/capsule shapes.
- `../fields.ts`: shared scalar field sampling for rigid and deformable solvers;
  range/falloff, deterministic sinusoidal turbulence and exponential drag.
- `../kinematic.ts`: the existing pose capture coordinate conversion plus
  zero response mass/inertia, prescribed linear and quaternion-delta angular
  velocity. This follows Cutlass's kinematic-body/contact-velocity convention;
  its integration into the Molang schedule is new.
- `core/rounded.mjs`: Cutlass `SphereBoxDetector` clamp/inside-face approach,
  analytic segment closest points, and bounded convex segment/box distance
  minimization. The capsule/box Molang implementation is a new adaptation;
  16 derivative bisections bound the segment parameter error, with box-face
  recovery when the segment intersects the box. It is not copied GJK/EPA.
- `core/dynamics.mjs`: local-axis slider rows and implicit compliant linear
  spring rows (stiffness, damping, CFM); optional pseudo-velocity contact rows
  for split impulse. Both reuse the existing mass-weighted impulse equations.
- `core/body-sleep.mjs`: per-body settings and compile-time joint islands,
  contact/field/motion wake-up; the terrain fingerprint adapter also watches
  individual sleepers when another body remains awake.
- Output compensates live ordinary animation ancestors. Animated rigid bones
  retain their native animation channels; source animations remain enabled.
- The mixed scene compiler runs rigid chunks before deformable chunks under
  one variable namespace, so pins and collisions read the current simulated
  transforms instead of relying on a second render/query feedback cycle.
- `core/minify.mjs` and `core/compute.mjs` accept a compact variable prefix for
  fragment exports. The existing token-aware name mapping preserves quoted
  bone names; exports use `v.sp_*` because there is no imported pack to scan.
  Chunk sizes are measured after that mapping. The mixed compiler also splits
  rigid carriers again in its final namespace, preserving their execution order.
- Model opening delegates to Blockbench's `open_model` action, as defined in
  `js/io/io.js` at Blockbench commit
  `9ce0c69767b69f2c73125e44fc93d3c700215260`. No custom model loader is installed.
  Export ZIPs contain JSON integration fragments, without pack scaffolding;
  geometry edits use the existing cube replacement and helper-bone output.

These are plugin adaptations, not claims that the source samples already
contained every combined feature. `tests/interactions.test.ts` covers force
integration/export parity, range/drag, prescribed motion, support/friction,
mixed pins, rounded contacts, sliders/springs, sleep, split impulse and live
parent compensation. Game-specific query timing still needs in-game review.

Evidence:

- `core/program.mjs`: bone pose queries, activation, interpolation, bone output.
- `core/dynamics.mjs`: rigid-body contacts, constraint solving, integration.
- `core/compute.mjs`: ordered animation evaluation and bounded Molang chunks.
- `preview/evaluator.js`: executing the same generated program for preview.
- `preview/transforms.js`: conversion to/from Blockbench's render transforms.

Upstream UI, pack-selection workflow and plugin registration are not reused.
