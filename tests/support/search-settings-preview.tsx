import { NextIntlClientProvider } from "next-intl";
import { createRoot } from "react-dom/client";
import { SearchSettingsSection } from "../../components/admin/search-settings-section";
import messages from "../../i18n/messages/zh.json";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Missing root");
}
createRoot(root).render(
  <NextIntlClientProvider locale="zh" messages={messages}>
    <main className="mx-auto min-w-0 max-w-[960px] px-4 py-6">
      <SearchSettingsSection />
    </main>
  </NextIntlClientProvider>
);
