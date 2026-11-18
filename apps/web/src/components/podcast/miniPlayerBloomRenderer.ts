import {
  BLOOM_WEBGL_FRAGMENT,
  getBloomPalette,
  getBloomTextureSize,
  MINI_PLAYER_BLOOM_STRENGTH,
} from "@lumoralingo/shared/mini-player-bloom";

/** Owns only GPU resources. Artwork is the already admitted/displayed DOM image:
 * no second fetch, persistent cache, or remote-image fallback is introduced. */
export function createBloomRenderer(
  canvas: HTMLCanvasElement,
  image: HTMLImageElement,
) {
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) return null;
  const shaders: WebGLShader[] = [],
    textures: WebGLTexture[] = [];
  let program: WebGLProgram | null = null,
    buffer: WebGLBuffer | null = null;
  const dispose = () => {
    textures.forEach((texture) => gl.deleteTexture(texture));
    shaders.forEach((shader) => gl.deleteShader(shader));
    if (buffer) gl.deleteBuffer(buffer);
    if (program) gl.deleteProgram(program);
  };
  try {
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("Bloom shader unavailable");
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw new Error("Bloom shader unavailable");
      return shader;
    };
    program = gl.createProgram();
    if (!program) throw new Error("Bloom program unavailable");
    gl.attachShader(
      program,
      compile(
        gl.VERTEX_SHADER,
        "attribute vec2 aPosition; varying vec2 vUv; void main(){vUv=aPosition*.5+.5; gl_Position=vec4(aPosition,0.,1.);}",
      ),
    );
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, BLOOM_WEBGL_FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw new Error("Bloom program unavailable");
    gl.useProgram(program);
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const position = gl.getAttribLocation(program, "aPosition");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const uniform = (name: string) => gl.getUniformLocation(program!, name);
    const thumbnail = document.createElement("canvas");
    thumbnail.width = thumbnail.height = 24;
    const ctx = thumbnail.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Bloom artwork unavailable");
    ctx.drawImage(image, 0, 0, 24, 24);
    // An origin-unclean image keeps its ordinary visible cover and solid surface.
    const palette = getBloomPalette(ctx.getImageData(0, 0, 24, 24).data);
    const soft = getBloomTextureSize(image.naturalWidth, image.naturalHeight);
    thumbnail.width = soft.width;
    thumbnail.height = soft.height;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, soft.width, soft.height);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    [image, thumbnail].forEach((source, i) => {
      const texture = gl.createTexture();
      if (!texture) throw new Error("Bloom texture unavailable");
      textures.push(texture);
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        source,
      );
      gl.uniform1i(uniform(i ? "uSoftArtwork" : "uArtwork"), i);
    });
    const aspect = image.naturalWidth / image.naturalHeight;
    gl.uniform2f(
      uniform("uArtworkScale"),
      aspect > 1 ? 1 / aspect : 1,
      aspect < 1 ? aspect : 1,
    );
    gl.uniform3fv(uniform("uColor"), palette.color);
    gl.uniform1f(uniform("uStrength"), MINI_PLAYER_BLOOM_STRENGTH);
    const sizeUniform = uniform("uSize"),
      coverUniform = uniform("uCover"),
      timeUniform = uniform("uTime"),
      surfaceUniform = uniform("uSurfaceColor");
    return {
      dispose,
      layout(
        width: number,
        height: number,
        cover: readonly number[],
        surface: readonly number[],
      ) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.max(1, Math.round(width * dpr));
        canvas.height = Math.max(1, Math.round(height * dpr));
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.uniform2f(sizeUniform, width, height);
        gl.uniform4fv(coverUniform, cover);
        gl.uniform3fv(surfaceUniform, surface);
      },
      draw(time: number) {
        gl.uniform1f(timeUniform, time);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
  } catch {
    dispose();
    return null;
  }
}
