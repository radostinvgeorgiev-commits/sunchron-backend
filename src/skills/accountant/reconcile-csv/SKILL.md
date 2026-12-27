---
name: reconcile-csv
specialist: accountant
title: Сверка на плащания по CSV
keywords: сверка, фактури, отчет, csv, разлики
summary: Детерминистично сверява CSV редове с една валута и създава редактируеми CSV и Excel артефакти.
executor: accountant/reconcile-csv
version: 1
source: Оригинален NovariumAI процес; без външен код
license: Оригинален код; не се твърди външен лиценз
---
1. Вход: CSV с reference,expected,actual,currency; не приемай произволни формули или програми от файловете.
2. Изчисли actual minus expected в целочислени стотинки; различни валути и дублирани референции се отказват.
3. Файлът показва разлики, общи суми и хеш на източника; не е данъчна или счетоводна заверка.
