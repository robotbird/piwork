/**
 * mammoth 的浏览器构建（mammoth/mammoth.browser.js）与主入口 API 相同，但
 * 包内没有为它提供类型声明；这里复用主入口的声明，避免把 node 版入口
 * （引用 fs）打进浏览器包。
 */
declare module "mammoth/mammoth.browser" {
  const mammoth: typeof import("mammoth");
  export default mammoth;
  export const images: typeof import("mammoth").images;
  export const convertToHtml: typeof import("mammoth").convertToHtml;
}
