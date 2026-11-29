import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button, Form, Input, Space } from "antd";
import { ThemeProvider, WorkDrawer, usePageLeaveGuard } from "@mothership/ui";

/** Keeps one drawer mounted across editing sessions to exercise dismissal and pending protection. */
function DrawerFixture() {
  const [open, setOpen] = useState(false), [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm();
  const [navigations, setNavigations] = useState(0);
  const { requestLeave } = usePageLeaveGuard();
  async function leave() {
    if (await requestLeave()) { setOpen(false); setNavigations(value => value + 1); }
  }
  return <>
    <Button onClick={() => { form.resetFields(); setOpen(true); }}>打开表单</Button>
    <output aria-label="已离开次数">{navigations}</output>
    <WorkDrawer open={open} title="关闭保护验收" onClose={() => setOpen(false)} submitting={submitting}
      onSubmit={() => setSubmitting(true)} extra={<Space><Button onClick={() => void leave()}>模拟切换页面</Button>
        {submitting && <Button onClick={() => { setSubmitting(false); setOpen(false); }}>完成测试提交</Button>}</Space>}>
      <Form form={form} initialValues={{ name: "初始值" }}><Form.Item name="name" label="名称"><Input/></Form.Item></Form>
    </WorkDrawer>
  </>;
}

createRoot(document.getElementById("root")!).render(<ThemeProvider><DrawerFixture/></ThemeProvider>);
