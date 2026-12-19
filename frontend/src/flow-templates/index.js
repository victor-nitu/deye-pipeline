const modules = import.meta.glob("./*/index.jsx", { eager: true });

export const templates = Object.values(modules)
  .map(({ template, default: Component }) => ({ ...template, Component }))
  .sort((a, b) => a.order - b.order);
