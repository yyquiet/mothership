import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Form, Input } from "antd";
import { ThemeProvider, WorkDrawer } from "@mothership/ui";

/** Keeps one drawer mounted across editing sessions to exercise dismissal and pending protection. */
function DrawerFixture() {
  const [open, setOpen] = useState(false), [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  return <>
    <Button onClick={() => { form.resetFields(); setOpen(true); }}>打开表单</Button>
    <WorkDrawer open={open} title="关闭保护验收" onClose={() => setOpen(false)} submitting={submitting}
      onSubmit={() => setSubmitting(true)} extra={submitting && <Button onClick={() => { setSubmitting(false); setOpen(false); }}>完成测试提交</Button>}>
      <Form form={form} initialValues={{ name: "初始值" }}><Form.Item name="name" label="名称"><Input/></Form.Item></Form>
    </WorkDrawer>
  </>;
}

createRoot(document.getElementById("root")!).render(<ThemeProvider><DrawerFixture/></ThemeProvider>);
