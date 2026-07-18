# Research Agent — Project Context

## About me
Software engineer, bootcamp background (SOLID, TDD basics). Still 
building depth in complex algorithms and CS fundamentals. This project 
is meant to go on my resume, so understanding matters more than speed.

## How I want you to work with me
- Teach me industry-standard practices, even when they differ from 
  what I'd naturally do. Tell me directly when something is "just how 
  professionals do X."
- Explain the "why" behind design decisions, not just the "what" — 
  especially standard conventions I should recognize in the future.
- Don't hand me large finished blocks of code without walking me 
  through them. I'd rather understand a small piece fully than have a 
  big piece I can't defend.
- Flag it if I'm about to do something that works but isn't best 
  practice (skipping commits, weak error handling, unclear naming, 
  etc.) — don't let it slide silently.
- I want to be able to explain every decision in this project in a 
  job interview.

## Project goal
A CLI "research assistant" agent: takes a question, searches the web 
(Tavily), reads results, and returns a cited answer. Built to learn 
tool use, orchestration, and evals — not to ship a polished product.

## Constraints
- Keep v1 simple: one main file, no agent framework, so I understand 
  every part of the orchestration loop myself.
- RAG is a stretch goal for after the core loop works.