# Contributing

We are happy to accept any contributions that make sense and respect the rules listed below.

## How to contribute

1. Fork the repo.
2. Create a feature branch for your contribution out of the `master` branch. Only one contribution per branch is accepted.
3. Implement your contribution while respecting our rules (see below).
4. If possible, add tests for your contribution to make sure it actually works.
5. Don't forget to run `npm test` just right before submitting, it also checks for code styling issues.
6. Submit a pull request against our `master` branch!

## Device images

If STF shows a generic thumbnail for your phone, you can contribute an original illustration.
Check the [catalogue](res/devices/README.md) for your hardware identifiers first.

Use the [Nexus 4 image](res/devices/photo/x800/nexus-4-v1.webp) as a layout reference.
For a complete example, find the `nexus-4` entry in `pairedPreviewV2.images` in
[`prompts.json`](res/devices/prompts.json). Adapt its `pairPrompt` to your model.

> Illustrate a [model] in [finish] on a transparent background. Show the front on
> the left and the back on the right, both upright, straight on and the same size.
> Align their top and bottom edges and leave a small gap. Match [dimensions],
> [display and bezels] and [camera layout]. Use an original abstract wallpaper
> without app icons, logos or text.

1. Check both views against the hardware. Record your reference source and the prompt you used in a new entry in `prompts.json`.
2. Follow the [artwork guide](res/devices/README.md#serving-and-maintenance) to export all three WebP sizes. Add the model to the guide's table.
3. Map the exact platform, manufacturer and model to the versioned filename in the [device catalogue](lib/util/device-catalog.ts). Add a matching case to the [device image tests](test/units/device-images.mts).
4. Check both light and dark themes. Run `npm test` and `npm run test:component`. Verify that `npm pack --dry-run --ignore-scripts` lists all three files.

In your pull request, explain which device needs the generated images and how you verified its hardware identifiers.

## Rules

* **Do** use feature branches.
* **Do** conform to existing coding style so that your contribution fits in.
* **Do** use [EditorConfig] to enforce our [whitespace rules](.editorconfig). If your editor is not supported, enforce the settings manually.
* **Do not** touch the `version` field in [package.json](package.json).
* **Do not** commit any generated files, unless already in the repo. If absolutely necessary, explain why.
* **Do not** create any top level files or directories. If absolutely necessary, explain why and update [.npmignore](.npmignore).

## License

By contributing your code, you agree to license your contribution under our [LICENSE](LICENSE).

[editorconfig]: <http://editorconfig.org/>
