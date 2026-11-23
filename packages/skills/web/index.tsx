import { Button, Form, Input, Space } from "antd";
import { PublicationPage, type ResourcePageProps } from "@mothership/publications/web";

/** Edits Skill instructions and imports text references into the publication preview. */
export function SkillsPage(props: ResourcePageProps) {
  return <PublicationPage {...props} segment="skills" title="Skill"
    notice="标识用小写英文字母和连字符。平台生成 SKILL.md，可添加文本参考文件；发布后在工作台同步时生效。"
    fields={<>
      <Form.Item name={["definition", "description"]} label="简介 / 适用场景" rules={[{ required: true, max: 500 }]}><Input.TextArea/></Form.Item>
      <Form.Item name={["definition", "instructions"]} label="SKILL.md 正文" rules={[{ required: true, max: 64000 }]}><Input.TextArea rows={7}/></Form.Item>
      <Form.List name={["definition", "files"]}>
        {(fields, { add, remove }) => <>
          {fields.map(({ key, name }) => <div key={key}>
            <Space align="baseline">
              <Form.Item name={[name, "path"]} rules={[{ required: true }]}><Input placeholder="references/guide.md"/></Form.Item>
              <Button type="link" onClick={() => remove(name)}>移除引用</Button>
            </Space>
            <Form.Item name={[name, "text"]}><Input.TextArea rows={2}/></Form.Item>
          </div>)}
          <Space wrap><Button onClick={() => add({ text: "" })}>添加文本引用</Button>
            <label>导入文件 <input className="ms-file-input" type="file" accept=".md,.txt,.json,.csv" multiple onChange={async (event) => {
              const files = [...(event.currentTarget.files ?? [])].slice(0, 25 - fields.length);
              event.currentTarget.value = "";
              for (const file of files) if (file.size <= 64_000) add({ path: "references/" + file.name, text: await file.text() });
            }}/></label>
          </Space>
        </>}
      </Form.List>
    </>}/>;
}
