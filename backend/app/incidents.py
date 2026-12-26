from dataclasses import dataclass


@dataclass
class IncidentTracker:
    """Turns noisy per-window scores into single incidents."""
    threshold: float
    confirm: int
    cooldown_s: float
    hits: int = 0
    active: bool = False
    last_hit: float = 0.0
    peak: float = 0.0

    def update(self, p: float, t: float) -> str | None:
        """Returns 'open', 'peak', 'close' or None."""
        positive = p >= self.threshold
        if self.active:
            if positive:
                self.last_hit = t
                if p > self.peak:
                    self.peak = p
                    return "peak"
                return None
            if t - self.last_hit >= self.cooldown_s:
                self.active, self.hits, self.peak = False, 0, 0.0
                return "close"
            return None
        if not positive:
            self.hits, self.peak = 0, 0.0
            return None
        self.hits += 1
        self.peak = max(self.peak, p)
        if self.hits >= self.confirm:
            self.active, self.last_hit = True, t
            return "open"
        return None
