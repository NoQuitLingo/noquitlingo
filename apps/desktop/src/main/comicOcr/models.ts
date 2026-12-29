import { totalmem } from "node:os";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { artifact, inspect, VerifiedModelFiles } from "../modelFiles";

const vl = "7ce6ff8e4aac449e61f6086641912161b09216ae";
const layout = "129c3f7aa406953441d56d443ac6883733d69f24";
export const compactCrops = totalmem() < 12 * 1024 ** 3;
export const engineSignature = `paddleocr-vl-1.8:oar-0.12.0:${vl}:${layout}:comic-v2${compactCrops ? "-compact" : ""}`;

function file(
  folder: "vl" | "layout",
  name: string,
  bytes: number,
  hash: string,
) {
  const recognition = folder === "vl";
  return artifact(
    `${folder}/${name}`,
    recognition
      ? "PaddlePaddle/PaddleOCR-VL-1.8"
      : "PaddlePaddle/PP-DocLayoutV4_safetensors",
    recognition ? vl : layout,
    name,
    bytes,
    hash,
  );
}

const files = [
  file(
    "vl",
    "model.safetensors",
    1_917_255_968,
    "f81de9c1db9fa5efcc0e7b330ae139303293706c071bbaeea2b0e8cd21c66b61",
  ),
  file(
    "layout",
    "model.safetensors",
    137_713_624,
    "93a2f6c7a0bdfe5c1d362d8494f042529fe62418967adeaa9126450a48cc38ee",
  ),
  file(
    "vl",
    "tokenizer.json",
    11_189_060,
    "c8a215a59183d0d0781adc33bacd3ce6162716f7fd568fb30234a74d69803a7d",
  ),
  file(
    "layout",
    "config.json",
    4_811,
    "e127db48760be55219b4873cd0e01e2284f4a6539193967b50dbf81014cf0aae",
  ),
  file(
    "vl",
    "config.json",
    2_155,
    "7dc0128ff592e66934f0894d894fef61a960a9446995801ff98c895b77c0c7f3",
  ),
  file(
    "vl",
    "chat_template.jinja",
    1_474,
    "2f27812dab7f333e471884e0c803d807f11953d5453140dfb1aaba234f872bc8",
  ),
  file(
    "vl",
    "preprocessor_config.json",
    641,
    "111872ab1e8bb7fd040ac5087bfced7ab8f011f02139b088cba294964c3b1d0e",
  ),
  file(
    "layout",
    "preprocessor_config.json",
    323,
    "48755e11ce7ce77d0a9438cc85d1f2350ec3d37d2fbacff82f38e0150d747f29",
  ),
];
export const modelBytes = files.reduce((n, file) => n + file.bytes, 0);

export class ComicModels extends VerifiedModelFiles {
  private async paths(create = false) {
    for (const folder of [this.directory, ...this.directories()]) {
      if (create) await mkdir(folder, { recursive: true, mode: 0o700 });
      const entry = await inspect(folder);
      if (entry && !entry.isDirectory())
        throw new Error("Invalid model directory");
    }
    return files.map((model) => ({
      model,
      path: join(this.directory, model.name),
    }));
  }
  directories() {
    return [join(this.directory, "vl"), join(this.directory, "layout")];
  }
  async installed(signal?: AbortSignal) {
    for (const { model, path } of await this.paths()) {
      if (!(await this.verify(model, path, signal))) return false;
    }
    return true;
  }
  async install(signal: AbortSignal, progress: (n: number) => void) {
    await this.installFiles(await this.paths(true), signal, progress);
  }
  async remove() {
    for (const { path } of await this.paths()) await rm(path, { force: true });
    this.checked.clear();
  }
}
