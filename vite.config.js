import { defineConfig } from 'vite';
import { resolve } from 'node:path';
export default defineConfig({
  base: './',
  build: {
    sourcemap: true,
    rollupOptions: { input: { student: resolve('src/student.html'), teacher: resolve('src/teacher.html'), dialog: resolve('src/dialog.html') } }
  }
});
