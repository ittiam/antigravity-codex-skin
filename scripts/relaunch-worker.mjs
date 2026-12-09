import { runRelaunchWorkerCli } from '../daemon/agy/relaunch-worker.mjs';
import { fileURLToPath } from 'node:url';

// agy-powertools 的 relaunch-worker 底部按 `process.argv[1] === 本模块路径`
// 判断是否自启动；作为库拷进 daemon/ 后 argv[1] 指向本入口，所以显式启动一次。
runRelaunchWorkerCli(fileURLToPath(import.meta.url)).then((code) => {
  process.exitCode = code;
});
