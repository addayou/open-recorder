/**
 * Fails fast with an actionable message when the active Node.js is too old.
 *
 * Without this, a stale Node fails deep inside a dependency with a message like
 * "ReferenceError: CustomEvent is not defined" — true but impossible to act on.
 * The floor matches `package.json#engines.node`, which matches what Vite and
 * electron-vite themselves require.
 */

const MIN_MAJOR = 20
const MIN_MINOR = 19
const ALT_MIN_MAJOR = 22
const ALT_MIN_MINOR = 12

const [major, minor] = process.versions.node.split('.').map(Number)

const ok =
  (major === MIN_MAJOR && minor >= MIN_MINOR) ||
  (major === ALT_MIN_MAJOR && minor >= ALT_MIN_MINOR) ||
  major > ALT_MIN_MAJOR

if (!ok) {
  console.error(`
  当前 Node.js 版本过低：v${process.versions.node}

  本项目需要 Node.js 20.19+ 或 22.12+（由 Vite / electron-vite 决定）。
  在 Node 18 上，依赖会用到的全局 CustomEvent 不存在，报错表现为：
    ReferenceError: CustomEvent is not defined
  Node.js ${process.versions.node} does not provide the globals Vite requires.

  修复方式（nvm）：
    nvm install 22.23.5
    nvm use 22.23.5
    npm run dev

  想以后新开终端默认就用它：
    nvm alias default 22.23.5
`)
  process.exit(1)
}
