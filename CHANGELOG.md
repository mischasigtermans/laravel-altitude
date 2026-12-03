# Changelog

All notable changes to this project will be documented in this file.

## [0.2.1] - Unreleased

### Added
- A notice after `boost:install` and `boost:update` that Altitude has moved to a hosted MCP server with plugins for Claude Code and Amp, and that this package gets no more updates. It gives the command to remove the package and the server's address.

## [0.2.0] - 2026-03-23

### Added
- Laravel 13 support
- Laravel Boost 2.x support

## [0.1.1] - 2025-01-03

### Added
- Auto-sync on first install when `.claude/agents` doesn't exist

## [0.1.0] - 2025-01-03

### Added
- Initial release
- Dynamic agent publishing based on installed packages
- Core agents: architect, database, docs, security
- Package-specific agents: livewire, alpine, flux, filament, pest, realtime
- Workflow commands: ship, test, debug, review, catchup, pint
- TALL stack guidelines for `.ai/guidelines/`
- Auto-sync on `boost:install` and `boost:update` events
- Manual sync via `php artisan altitude:sync`
- Configurable package-to-agent mapping
- Optional Telescope MCP integration for enhanced debugging
- Laravel 11 and 12 support
