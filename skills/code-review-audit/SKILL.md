---
name: code-review-audit
description: Comprehensive code review checklist focusing on security, performance bottlenecks, race conditions, edge cases, and maintainability.
---

# Code Review & Security Audit Skill

Use this skill when auditing pull requests, validating modified codebases, or performing pre-commit checks.

## Audit Checklist:
1. **Security & Injection**: Ensure shell commands, SQL queries, and file paths are sanitized against command injection and directory traversal.
2. **Race Conditions**: Verify asynchronous operations, WebSocket handlers, and DOM mutations avoid double-submit collisions.
3. **Resource Leaks**: Ensure timers (`setInterval`, `setTimeout`) and event listeners are properly deregistered in cleanup lifecycles.
4. **Error Handling**: Validate that promises, JSON parses, and system calls handle exceptions without unhandled rejections.
5. **Code Limits & Cleanliness**: Enforce project conventions, such as keeping files focused and strictly within line limits.
