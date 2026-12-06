'use strict';
const input = document.getElementById('password');
document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault();
  const value = input.value;
  input.value = '';
  window.workspacePassword.answer(value);
});
document.getElementById('cancel').addEventListener('click', () => window.workspacePassword.answer(null));
document.addEventListener('keydown', event => { if (event.key === 'Escape') window.workspacePassword.answer(null); });
