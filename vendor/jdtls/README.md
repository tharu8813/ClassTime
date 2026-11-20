# Offline Eclipse JDT LS distribution

Place the **extracted complete** Eclipse JDT Language Server release contents in this
folder before building a ClassTime offline installer. It needs a `plugins` directory
and `config_win` directory. An incomplete install is ignored, and ClassTime uses
its built-in Java completions instead.

The server also needs a Java 25+ runtime (see `vendor/jdk`). Runtime internet
fetches are never performed by ClassTime. See `docs/JDTLS_OFFLINE.md`.
