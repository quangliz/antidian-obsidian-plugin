# Contributing to Antidian

Thanks for helping out. Bug reports, ideas, and pull requests are welcome.

## Reporting a bug or asking for a feature

Open an [issue](https://github.com/quangliz/antidian-obsidian-plugin/issues). For a bug, include your Obsidian version, operating system, the Antidian version, the steps that trigger it, and anything shown in the developer console (**View → Toggle Developer Tools**).

## Before you write code

- Read [AGENTS.md](AGENTS.md) for the project's rules (what belongs in core, the safety rules for vault access, the permission modes) and [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit together.
- For a large feature, open an issue first so we can agree on the scope before you spend time on it.

## Setup

```bash
npm install     # install dependencies
npm run dev     # watch build
npm test        # core unit tests (no Obsidian needed)
npm run lint    # ESLint with the Obsidian rules
npm run build   # typecheck and production bundle
```

To try a build, copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/antidian/` in a test vault, then reload Obsidian.

## Pull requests

- **Branch**: open the PR from a feature branch in your fork, not from your fork's `main`.
- **Size**: keep one feature or fix per PR. Several unrelated changes in one PR will be asked to be split.
- **Tests**: add or update unit tests in `test/` for logic in `src/core/`.
- **Checks**: `npm test`, `npm run lint`, and `npm run build` must pass. CI runs them on Node 22 and 24, and `main` only accepts PRs whose checks pass and that have been approved.
- **Docs**: [README.md](README.md) and the [user guide](GUIDE.md) are written for Obsidian users, not developers. Describe user-facing changes in your PR and leave the README, the guide, and their translations ([README.zh-CN.md](README.zh-CN.md), [GUIDE.zh-CN.md](GUIDE.zh-CN.md)) to the maintainer. Architecture changes go in [ARCHITECTURE.md](ARCHITECTURE.md).
- **Process spawning**: Antidian starts `agy` directly, never through a shell (`shell: true`, `cmd.exe`, `sh -c`). Please keep it that way.

## License

By contributing, you agree that your contributions are licensed under the project's [0BSD](LICENSE) license.
