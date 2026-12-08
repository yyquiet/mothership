import { expect, test } from "bun:test";
import { describePluginDiagnostic, publicPluginDiagnostic } from "../../diagnostics";

test("public diagnostics retain only known rules, safe package metadata and valid source positions", () => {
  expect(publicPluginDiagnostic({rule:"client-native-import",file:"dist/client.js",line:168,column:30,reference:"notes",token:"private",message:"private"})).toEqual({
    rule:"client-native-import",file:"dist/client.js",line:168,column:30,reference:"notes",
  });
  expect(publicPluginDiagnostic({rule:"unknown",file:"dist/client.js"})).toBeUndefined();
  for(const file of ["/data/home/user/project/client.js","../private",".env",".aws/credentials","https://example.invalid/key"]){
    const result=publicPluginDiagnostic({rule:"missing-file",file,line:12,column:3,reference:"https://example.invalid/?token=secret"});
    expect(result).toEqual({rule:"missing-file"});
  }
  expect(publicPluginDiagnostic({rule:"missing-file",file:"client.js",line:-1,column:Infinity})).toEqual({rule:"missing-file",file:"client.js"});
});

test("an unsupported-loading explanation can be copied as an actionable author task without raw failure data", () => {
  const result=describePluginDiagnostic({code:"open-dependency",diagnostic:{rule:"client-native-import",file:"client.js",line:168,column:30},message:"private-stack",token:"private"});
  expect(result?.title).toContain("暂不支持");
  expect(result?.location).toBe("client.js:168:30");
  expect(result?.suggestions.join(" ")).toContain("require.async");
  expect(result?.copyText).toContain("client-native-import");
  expect(result?.copyText).toContain("client.js:168:30");
  expect(result?.copyText).toContain("重新检查");
  expect(result?.copyText).not.toContain("private");
  expect(describePluginDiagnostic({code:"open-dependency",diagnostic:{rule:"unknown"}})).toBeUndefined();
});

test("missing dependencies name the required package and do not reuse the unsupported-loading diagnosis", () => {
  const result=describePluginDiagnostic({code:"open-dependency",diagnostic:{rule:"missing-dependency",file:"package.json",reference:"@team/notes"}});
  expect(result?.title).toContain("缺少");
  expect(result?.reason).toContain("@team/notes");
  expect(result?.suggestions.join(" ")).toContain("bundledDependencies");
  expect(result?.title).not.toContain("暂不支持");
});

test("an invalid extra bundled entry gives deletion guidance instead of claiming a missing dependency", () => {
  const result=describePluginDiagnostic({diagnostic:{rule:"invalid-bundled-declaration",file:"package.json",reference:"unused"}});
  expect(result?.title).toContain("声明无效");
  expect(result?.reason).toContain("unused");
  expect(result?.suggestions.join(" ")).toContain("删除");
  expect(result?.title).not.toContain("缺少");
});

test("patch entry guidance names the unsupported reference and the exports-based correction without exposing unsafe paths", () => {
  const description = describePluginDiagnostic({ diagnostic: { rule: "invalid-patch-module", file: "patch.json", line: 4, column: 15, reference: "./src/host-driver.js" } });
  for (const text of ["规则：invalid-patch-module", "位置：patch.json:4:15", "./src/host-driver.js", "exports", "name"])
    expect(description?.copyText).toContain(text);
  const unsafe = describePluginDiagnostic({ diagnostic: { rule: "invalid-patch-module", file: "/data/home/private.patch", reference: "https://private.invalid/?token=secret" } });
  expect(unsafe?.copyText).not.toContain("private");
  expect(unsafe?.copyText).not.toContain("secret");
});
