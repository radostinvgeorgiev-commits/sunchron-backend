---
name: "reconcile-csv"
description: "Детерминистично сверява CSV редове с една валута и създава редактируеми CSV и Excel артефакти. Подходящо при: сверка, фактури, отчет, csv, разлики."
license: "Оригинален код; не се твърди външен лиценз"
metadata:
  novarium-specialist: "accountant"
  novarium-title: "Сверка на плащания по CSV"
  novarium-keywords: "сверка, фактури, отчет, csv, разлики"
  novarium-summary: "Детерминистично сверява CSV редове с една валута и създава редактируеми CSV и Excel артефакти."
  novarium-executor: "accountant/reconcile-csv"
  novarium-version: "1"
  novarium-source: "Оригинален NovariumAI процес; без външен код"
---
1. Вход: CSV с reference,expected,actual,currency; не приемай произволни формули или програми от файловете.
2. Изчисли actual minus expected в целочислени стотинки; различни валути и дублирани референции се отказват.
3. Файлът показва разлики, общи суми и хеш на източника; не е данъчна или счетоводна заверка.
