import { runtimeRequire } from "../runtimeModules.js";
// Baileys imports sharp lazily when generating a thumbnail.
export default runtimeRequire()("sharp");
