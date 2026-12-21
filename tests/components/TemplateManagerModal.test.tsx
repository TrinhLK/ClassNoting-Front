import React from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import TemplateManagerModal from "@/app/components/TemplateManagerModal";
import { readWordTemplateImport } from "@/app/lib/docx/templateReader";
import { saveWordFile } from "@/app/lib/docx/templateStorage";
import { saveCustomTemplate, getCustomTemplates } from "@/app/lib/db";

vi.mock("@/app/context/AuthContext", () => { const user = {uid:"owner"}; return {useAuth: () => ({user})}; });
vi.mock("@/app/context/GlobalUIProvider", () => ({useGlobalUI: () => ({toast:{success:vi.fn(),error:vi.fn(),warning:vi.fn()},confirm:vi.fn()})}));
vi.mock("@/app/lib/db", () => ({getCustomTemplates:vi.fn(),saveCustomTemplate:vi.fn(),deleteCustomTemplate:vi.fn()}));
vi.mock("@/app/lib/docx/templateReader", () => ({readWordTemplateImport:vi.fn(),readWordTemplate:vi.fn()}));
vi.mock("@/app/lib/docx/wordTemplate", () => ({wordTemplateForms:async()=>[],selectWordForm:vi.fn()}));
vi.mock("@/app/lib/docx/templateStorage", () => ({saveWordFile:vi.fn(async (_file:File,name:string)=>({path:"users/owner/uploads/word/template.docx",name}))}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCustomTemplates).mockResolvedValue([]);
  vi.mocked(saveCustomTemplate).mockResolvedValue("uploaded-template");
  vi.mocked(readWordTemplateImport).mockImplementation(async file => ({file, markdown:"## Kết quả\nVăn phong báo cáo mẫu.", changes:[]}));
});

it("reviews a Word upload, persists the selected interpretation and selects the saved template", async () => {
  const onSelectTemplate = vi.fn();
  render(<TemplateManagerModal isOpen onClose={vi.fn()} onSelectTemplate={onSelectTemplate} />);
  const file = new File(["word"],"Báo cáo tháng.docx");
  fireEvent.change(screen.getByLabelText("Chọn file Word làm mẫu biên bản"),{target:{files:[file]}});
  await screen.findByDisplayValue("Báo cáo tháng");
  expect(screen.getByRole("status")).toHaveTextContent("Không có thành phần cần loại bỏ");
  expect(screen.getByLabelText("Nội dung mẫu")).toHaveValue("## Kết quả\nVăn phong báo cáo mẫu.");
  expect(saveCustomTemplate).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Cách sử dụng mẫu"),{target:{value:"example"}});
  fireEvent.click(screen.getByRole("button",{name:"Lưu mẫu mới"}));
  await waitFor(()=>expect(saveCustomTemplate).toHaveBeenCalledWith("owner",expect.objectContaining({sourceFileName:file.name,sourceMode:"example",structure:"## Kết quả\nVăn phong báo cáo mẫu."})));
  fireEvent.click(await screen.findByRole("button",{name:"Sử dụng mẫu này"}));
  expect(onSelectTemplate).toHaveBeenCalledWith(expect.objectContaining({id:"uploaded-template",sourceMode:"example",wordSource:{path:"users/owner/uploads/word/template.docx",name:file.name}}));
});

it("shows an import error without saving or replacing the current template", async () => {
  vi.mocked(readWordTemplateImport).mockRejectedValue(new Error("File mẫu tối đa 5 MB."));
  render(<TemplateManagerModal isOpen onClose={vi.fn()} onSelectTemplate={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Chọn file Word làm mẫu biên bản"),{target:{files:[new File(["x"],"bad.docx")]}});
  expect(await screen.findByRole("alert")).toHaveTextContent("5 MB");
  expect(saveCustomTemplate).not.toHaveBeenCalled();
  expect(screen.getByRole("button",{name:"Sử dụng mẫu này"})).toBeEnabled();
});

it("reports the affected Word part and stores the sanitized file", async () => {
  const file = new File(["original"], "mau.docx");
  const cleaned = new File(["sanitized"], file.name);
  vi.mocked(readWordTemplateImport).mockResolvedValue({
    file: cleaned,
    markdown: "## Kết quả",
    changes: [{ part: "word/_rels/document.xml.rels", kind: "Liên kết ngoài", count: 1 }],
  });
  render(<TemplateManagerModal isOpen onClose={vi.fn()} onSelectTemplate={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Chọn file Word làm mẫu biên bản"), { target: { files: [file] } });
  const details = await screen.findByText("Đã làm sạch file Word. Xem chi tiết.");
  fireEvent.click(details);
  expect(screen.getByRole("status")).toHaveTextContent("Liên kết ngoài (1) · word/_rels/document.xml.rels");
  fireEvent.click(screen.getByRole("button", { name: "Lưu mẫu mới" }));
  await waitFor(() => expect(saveWordFile).toHaveBeenCalledWith(cleaned, file.name));
});

it("offers detailed analysis as an opt-in", async () => {
  const select = vi.fn();
  render(<TemplateManagerModal isOpen onClose={vi.fn()} onSelectTemplate={select} />);
  const detailed = await screen.findByRole("checkbox", { name: /Phân tích chi tiết/ });
  expect(detailed).not.toBeChecked();
  fireEvent.click(detailed);
  fireEvent.click(screen.getByRole("button", { name: /Sử dụng mẫu này/ }));
  expect(select).toHaveBeenCalledWith(expect.objectContaining({ id: "GENERAL" }), true);
});
