import { runtimeRequire } from "./runtimeModules.js";

let imageSharpPromise = null;
let imageLibTestOverrides = null;

export const resetImageLibTestOverrides = () => {
	imageLibTestOverrides = null;
};

export const setImageLibTestOverrides = (overrides = null) => {
	imageLibTestOverrides =
		overrides && typeof overrides === "object" ? overrides : null;
};

export const getImageSharp = async () => {
	if (typeof imageLibTestOverrides?.getImageSharp === "function") {
		return imageLibTestOverrides.getImageSharp();
	}
	if (!imageSharpPromise) {
		imageSharpPromise = (async () => {
			try {
				const mod = runtimeRequire()("sharp");
				const sharp = mod?.default || mod;
				return typeof sharp === "function" ? sharp : null;
			} catch {
				return null;
			}
		})();
	}
	return imageSharpPromise;
};
