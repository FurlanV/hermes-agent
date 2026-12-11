"""Bundled locale catalogs (``<lang>[.<surface>].yaml``), read as files by ``agent.i18n``.

A package only so a wheel ships the catalogs at ``<site-packages>/locales``, where
``agent.i18n._locales_dir`` looks when there is no source tree. Nothing imports it.
"""
