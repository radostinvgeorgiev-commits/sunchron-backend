import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMemoryGraph } from '../src/services/memoryGraphService.js';
import { exportCanvasDocument } from '../src/services/canvasExportService.js';

test('изолация по ownerId в графа', () => {
  const memories = [
    { id: '1', ownerId: 'user1', title: 'Среща с Иван', content: 'Обсъдихме проект Novarium' },
    { id: '2', ownerId: 'user2', title: 'Чужд спомен', content: 'Не трябва да се вижда' }
  ];
  const graph = buildMemoryGraph({ ownerId: 'user1', memories });
  assert.equal(graph.ownerId, 'user1');
  assert.ok(graph.nodeCount > 0);
  assert.ok(!graph.nodes.some(n => n.label.includes('Чужд')));
});

test('графът създава възли и връзки', () => {
  const memories = [
    { id: 'm1', ownerId: 'u1', title: 'Решение за проекта', content: 'Реших да работя по проект NovariumAI с екипа' }
  ];
  const graph = buildMemoryGraph({ ownerId: 'u1', memories });
  assert.ok(graph.nodes.some(n => n.type === 'project' || n.type === 'decision' || n.type === 'memory'));
  assert.ok(graph.edgeCount >= 0);
  assert.ok(graph.nodeCount <= 200);
});

test('не включва чувствителни данни', () => {
  const memories = [
    { id: 's', ownerId: 'u1', title: 'Secret', content: 'password: secret123', password: 'x' }
  ];
  const graph = buildMemoryGraph({ ownerId: 'u1', memories });
  assert.equal(graph.nodeCount, 0);
});

test('Markdown експорт', () => {
  const doc = exportCanvasDocument({
    title: 'Моят план',
    sections: [
      { heading: 'Цели', body: 'Да пусна NovariumAI' },
      { heading: 'Стъпки', body: '1. Тест\n2. Деплой' }
    ],
    format: 'markdown'
  });
  assert.equal(doc.mimeType, 'text/markdown; charset=utf-8');
  assert.ok(doc.filename.endsWith('.md'));
  assert.ok(doc.content.includes('# Моят план'));
  assert.ok(doc.content.includes('## Цели'));
});

test('HTML експорт с XSS екраниране', () => {
  const doc = exportCanvasDocument({
    title: '<script>alert(1)</script>',
    sections: [
      { heading: 'Test', body: '<img src=x onerror=alert(1)>' }
    ],
    format: 'html'
  });
  assert.equal(doc.mimeType, 'text/html; charset=utf-8');
  assert.ok(doc.filename.endsWith('.html'));
  assert.ok(!doc.content.includes('<script>'));
  assert.ok(doc.content.includes('&lt;script&gt;'));
  assert.ok(doc.content.includes('&lt;img'));
  assert.ok(doc.content.includes('<!DOCTYPE html>'));
});
