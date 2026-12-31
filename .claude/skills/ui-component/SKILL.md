---
name: ui-component
description: Build or change a shared component of the STF web UI (res/app/src/components), one at a time - references first, then the component on Mantine, its stories, a sample integration, and a person's approval. Use when someone asks for a new UI component, to restyle one, or to move a page of STF to the shared components.
argument-hint: <component name>
---

# UI component

One component at a time. **A person approves it before the next one starts.** "The reviewer" below is
that person, never Claude. Stop at every point marked **Reviewer**, and don't build ahead of the answer.

## Ground rules

- **Mantine does the behaviour**: focus, keyboard, loading, disabled, popovers. Style it, don't replace
  it. No Tailwind, no other component library in the app.
- **One set of components.** The classic pages and the canvas
  ([#1351](https://github.com/DeviceFarmer/stf/issues/1351)) share them. Before making one, search
  `components/` and `ui/` for one to extend.
- **The API follows shadcn's**: `variant`, `size`, `asChild`, plain children, native props passed on.
- **Primitives and composites are separate.** A primitive is one control, such as Button: it goes in
  `components/ui`, under `Primitives/` in Storybook. A composite is made of primitives or lays out a part
  of the screen, such as SidePanel: `components/composite/<module>`, under `Composites/`.
- **Self-contained**: a file in `components/` imports nothing from the rest of STF. Every component has
  its own stories, and the pages only put components together.
- **Both colour schemes** and the keyboard always work. On touch screens the targets get larger.
- Small pull requests that work on their own.

## 1. References

Collect how the component looks and behaves elsewhere, before writing code:

- **Figma UI3**: screenshots at 100%, light and dark, from the design file the reviewer names.
- **[figui3](https://github.com/rogie/figui3)** (MIT): the closest to UI3 in code. Take exact values from it.
- Any other product the reviewer names. Use screenshots of its public pages for looks and sizes only.
  Don't copy code whose licence doesn't allow it.

Save screenshots in `res/app/.storybook/references/<component>/`. Git ignores them, because they
belong to others. Don't add them to a commit or a pull request.

Then list the component's uses in STF (`grep` for the Mantine one). The variants come from those uses
and the references, not from guesses.

## 2. Build

In `res/app/src/components/ui/`, or `res/app/src/components/composite/<module>/`:

| File | What it holds |
| --- | --- |
| `<name>.tsx` | The component, on top of Mantine's |
| `<name>.module.css` | Its look, from the tokens in `tokens.css` |
| `<name>.test.tsx` | What it promises: behaviour, not colours |
| `<name>.stories.tsx` | `Playground` and `Compare` |

`button.*` is the example to follow. Things that went wrong before:

- Never load figui3's own CSS in the app. It restyles every `<button>` and `html`. Copy the rules you
  need, and keep its notice (`FIGUI3-LICENSE`).
- Prefix the variants given to Mantine (`ui-default`), or Mantine adds its own colours for names it knows.
- Write selectors as `.root[data-variant]`, so they win over Mantine's in any import order.

## 3. Stories

```sh
npm run storybook
```

- `Playground` has controls for every prop.
- `Compare` shows ours next to every reference, in every variant and state.

Look at it yourself first, in light and dark: normal, hover, pressed, keyboard focus, disabled,
loading. Compare measured values with figui3's (`getComputedStyle`), not by eye.

**Reviewer:** show `Compare`. List every difference from the references, and why.

## 4. Sample integration

Replace **every** use on one real page. Use the component as it is: if the page needs something it
lacks, add that to the component and its stories, not to the page.

Parts in `ui/` are shared, so a change there shows on other pages too. Say which ones.

Run STF from this branch with a device connected
([Run STF from source](../../../doc/development/local.md)) and use the page: click the controls, and
check both schemes and a narrow window.

**Reviewer:** hand over the running page to play with.

## 5. Changes

Make the requested changes in the component, update its stories, and go back to step 3 or 4. Repeat
until the reviewer says it's approved. Silence or a new topic isn't approval.

## 6. Finish

```sh
npm test
npm run test:component
npm run build
```

- New or changed text: `node build.mts translate-extract`, and commit only `stf.pot`. Transifex does the
  languages ([Translations](../../../doc/TRANSLATING.md)).
- Commit, push or open a pull request only when the reviewer asks. In the pull request, say what
  changed, what other pages it touches, and what wasn't tested.

Then start the next component at step 1.
