declare module 'docs' {
  import type { DocsClient } from '@aprovan/docs/extensions';
  export const read: DocsClient['read'];
  export const image: DocsClient['image'];
  export const media: DocsClient['media'];
  export const open: DocsClient['open'];
  export const write: DocsClient['write'];
  export const create: DocsClient['create'];
  const save: DocsClient['export'];
  export { save as export };
  export const get: DocsClient['get'];
  export const set: DocsClient['set'];
  export const scroll: DocsClient['scroll'];
}
