// 把 better-sqlite3 的原生二进制从 node_modules 拷到 pkg 产物目录，
// 供打包后的 exe 通过 nativeBinding 从磁盘加载（pkg 快照内无法 dlopen .node）。
//
// 用法：在 core 目录下执行 `node ../tools/copy-native-binding.cjs [platform-arch]`
// 默认平台取当前环境，Windows 打包传 win32-x64。
const fs = require('node:fs');
const path = require('node:path');

const platform = process.argv[2] || `${process.platform}-${process.arch}`;
const coreDir = process.cwd();
const pkgRoot = path.resolve(
    path.dirname(require.resolve('better-sqlite3', { paths: [coreDir] })),
    '..',
);
const src = path.join(pkgRoot, 'prebuilds', `${platform}.node`);
const outDir = path.join(coreDir, 'dist', 'bin');
const dst = path.join(outDir, 'better_sqlite3.node');

if (!fs.existsSync(src)) {
    console.error(`[pkg] 找不到原生二进制: ${src}`);
    process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(src, dst);
console.log(`[pkg] 已复制原生绑定 -> ${dst}`);
