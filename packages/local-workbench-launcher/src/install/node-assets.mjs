/** These hashes and sizes identify exact files in Node's v24.24.0 SHASUMS256 and official distribution. */
export const nodeVersion = "24.24.0";
export const nodeTargets = [
  ["macos", "arm64", "darwin-arm64.tar.gz", 53188409, "a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"],
  ["macos", "x64", "darwin-x64.tar.gz", 54598457, "584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272"],
  ["linux", "arm64", "linux-arm64.tar.gz", 58151492, "b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8"],
  ["linux", "x64", "linux-x64.tar.gz", 58536341, "dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937"],
  ["windows", "arm64", "win-arm64.zip", 33985219, "e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f"],
  ["windows", "x64", "win-x64.zip", 37858374, "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"],
].map(([os, arch, suffix, bytes, sha256]) => {
  const archive = "node-v" + nodeVersion + "-" + suffix;
  return { os, arch, archive, node: { bytes, sha256,
    url: "https://mirrors.tuna.tsinghua.edu.cn/nodejs-release/v" + nodeVersion + "/" + archive } };
});
