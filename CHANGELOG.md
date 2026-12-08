# Changelog

All notable changes to this integration are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.2] - 2026-12-08

### Changed

- Trademark notice of Aruba in the README, the docs and THIRD_PARTY_NOTICES

## [0.1.1] - 2026-12-02

### Added

- First version: Aruba Instant cluster read through the REST API of the master AP (HTTPS 4343, pinned
  self-signed certificate, two-click trust), read only (`show aps` and `show clients` only): access points
  online, Wi-Fi clients, presence of up to 32 chosen MAC addresses with an away delay; one session per
  read, always logged out; refused credentials kept as an 8-bit salted mark and never tried again alone;
  429/5xx pause kept in `/data`; docs in English and French.

[Unreleased]: https://github.com/LM1LC3N7/gladys-aruba-instant/compare/v0.1.2...HEAD
[0.1.2]: https://github.com/LM1LC3N7/gladys-aruba-instant/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/LM1LC3N7/gladys-aruba-instant/releases/tag/v0.1.1
