const reads = {
  folder: { files: '**/*.md' },
  images: { files: '**/*.{png,jpg,jpeg,webp,gif,PNG,JPG,JPEG}' },
};
export default {
  api: 1,
  name: 'books',
  title: 'Books',
  version: '0.1.0',
  description:
    'Read a folder of Markdown chapters as a book, arrange its chapters, and export EPUB. Opens Longform projects from Obsidian.',
  views: [
    { id: 'book', label: 'Book', requires: ['book'], reads },
    { id: 'longform', label: 'Book', requires: ['longform'], reads },
    {
      id: 'shelf',
      label: 'Shelf',
      requires: ['shelf'],
      reads: { books: { files: '**/*.md' } },
    },
  ],
  writes: ['book', 'data', 'title', 'summary'],
  images: ['book.cover'],
  creates: true,
  exports: [
    { id: 'epub', label: 'EPUB', type: 'application/epub+zip' },
    { id: 'markdown', label: 'Markdown', type: 'text/markdown' },
  ],
  templates: [
    {
      id: 'book',
      label: 'New book',
      description: 'A book page and a first chapter',
      open: 'README.md',
      files: {
        'README.md':
          '---\ntitle: "{{title}}"\ndata:\n  chapters:\n    files: chapters/**/*.md\nbook:\n  language: en\n---\n',
        'chapters/Chapter 1.md': '',
      },
    },
    {
      id: 'adopt',
      label: 'Make a folder a book',
      description: 'Adds a book page to a folder that already has chapters',
      open: 'Book.md',
      files: { 'Book.md': '---\ntitle: "{{title}}"\nbook: {}\n---\n' },
    },
    {
      id: 'shelf',
      label: 'Bookshelf',
      description: 'Shows the covers of every book in a folder',
      open: 'Shelf.md',
      files: { 'Shelf.md': '---\ntitle: "{{title}}"\nshelf: {}\n---\n' },
    },
  ],
};
