import { createRoot } from "react-dom/client";
import { BrowserImportDialog } from "../../components/dashboard/chat/browser-import-dialog";

// The headless page's only connection is the test's in-process owner route.
const root = createRoot(document.body);
window.openImport = () => root.render(<BrowserImportDialog open state={null} call={window.ownerRequest}
  onOpenChange={() => root.render(null)} apply={() => {}} />);
