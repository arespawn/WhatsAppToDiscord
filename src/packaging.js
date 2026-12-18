import { isSea } from "node:sea";

export const sea = isSea();
export const packaged = sea || Boolean(process.pkg);
