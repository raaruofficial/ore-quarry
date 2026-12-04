# feed

Feed adapters implementing FEED_CONTRACT.md: the live poller stream, the
replay form (same event vocabulary on an offset clock), and the ghost form
(NIGHTSHIFT overlay, pre-settlement, expires at round close). Adapters emit
contract events only; the scene never reads raw chain data.
