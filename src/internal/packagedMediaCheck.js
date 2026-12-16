import { extractImageThumb } from "baileys";
import { getImageSharp } from "../imageLibs.js";
import { createStickerSendContentNormalizer } from "./stickerSendNormalization.js";

// Exercise the public Baileys thumbnail helper and the actual sticker pipeline.
// Two different frames catch renderers that silently produce a static image.
export async function checkPackagedMedia() {
	const sharp = await getImageSharp();
	if (!sharp) throw new Error("Missing packaged image library");
	const png = await sharp({
		create: { width: 16, height: 16, channels: 3, background: "#ff0000" },
	})
		.png()
		.toBuffer();
	const thumb = await extractImageThumb(png, 8);
	const thumbnail = await sharp(thumb.buffer).metadata();
	if (thumbnail.width !== 8 || thumbnail.format !== "jpeg")
		throw new Error("Packaged thumbnail check failed");
	const animation = {
		v: "5.7.4",
		fr: 10,
		ip: 0,
		op: 2,
		w: 16,
		h: 16,
		assets: [],
		layers: ["#ff0000", "#0000ff"].map((sc, index) => ({
			ty: 1,
			ind: index + 1,
			sc,
			sw: 16,
			sh: 16,
			sr: 1,
			ip: index,
			op: index + 1,
			st: 0,
			ks: {
				o: { a: 0, k: 100 },
				r: { a: 0, k: 0 },
				p: { a: 0, k: [0, 0, 0] },
				a: { a: 0, k: [0, 0, 0] },
				s: { a: 0, k: [100, 100, 100] },
			},
		})),
	};
	// Lottie paints bottom layers first. A collapsed layer must not prevent
	// the two visible frames above it from drawing.
	const collapsed = structuredClone(animation.layers[0]);
	collapsed.ind = 3;
	collapsed.ks.s.k = [0, 0, 100];
	animation.layers.push(collapsed);
	const convert = createStickerSendContentNormalizer({ getImageSharp });
	const result = await convert({
		attachment: {
			isSticker: true,
			discordStickerFormat: 3,
			contentType: "application/json",
			url: `data:application/json;base64,${Buffer.from(JSON.stringify(animation)).toString("base64")}`,
		},
	});
	if (!result?.isAnimated)
		throw new Error("Packaged sticker conversion failed");
	const meta = await sharp(result.sticker, { animated: true }).metadata();
	if (meta.format !== "webp" || meta.pages !== 2 || meta.width !== 512)
		throw new Error("Packaged sticker lost its animation");
}
