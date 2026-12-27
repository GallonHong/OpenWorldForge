//! Daily planning weights are relative estimates, never a population count.
//! One origin/destination pair owns one budget. Doors can distribute that
//! budget but cannot manufacture extra passers-by.
use super::*;

pub(super) fn daily(o: &Object) -> u32 {
    let base = demand(o.role);
    if o.role != Use::House {
        return base;
    }
    let [lo, hi] = o.bounds;
    let area = |i: usize| hi[i].abs_diff(lo[i]) + 1;
    // A 5x5, two-storey house is the reference dwelling. Measurements are
    // independent of rotation, route choice and whether the house is open.
    let size = area(0) * area(2) * (area(1) / 4).max(1);
    (base * size).div_ceil(50).clamp(4, 256)
}
fn split(total: u32, weights: &[u64]) -> Vec<u32> {
    let sum = weights.iter().sum::<u64>();
    if sum == 0 {
        return vec![0; weights.len()];
    }
    let mut quotas = Vec::with_capacity(weights.len());
    let mut remainders = Vec::with_capacity(weights.len());
    for (i, &w) in weights.iter().enumerate() {
        let n = u64::from(total) * w;
        quotas.push((n / sum) as u32);
        remainders.push((std::cmp::Reverse(n % sum), i));
    }
    remainders.sort_unstable();
    let left = total - quotas.iter().sum::<u32>();
    for (_, i) in remainders.into_iter().take(left as usize) {
        quotas[i] += 1;
    }
    quotas
}
pub(super) struct Access {
    pub route: Route,
    pub fronts: u32,
    pub extra: usize,
    pub weight: u64,
}
fn long_rises(path: &[Pos]) -> u64 {
    let mut rise = 0;
    let mut count = 0;
    for p in path.windows(2) {
        rise = if p[1][1] > p[0][1] { rise + 1 } else { 0 };
        if rise > 3 {
            count += 1;
        }
    }
    count
}
pub(super) fn assign(access: Vec<Access>, amount: u32, metrics: &mut Metrics) -> Vec<Route> {
    let flows = split(amount, &access.iter().map(|v| v.weight).collect::<Vec<_>>());
    let mut result = vec![];
    for (mut choice, quota) in access.into_iter().zip(flows) {
        if quota == 0 {
            continue;
        }
        let r = &mut choice.route;
        r.demand = quota;
        metrics.frontages += choice.fronts * quota;
        if choice.fronts > 0 {
            metrics.plaza_trips += quota;
        }
        let count = u64::from(quota);
        metrics.walk += (r.path.len() as u64 - 1) * count;
        metrics.climb += u64::from(r.climb) * count;
        metrics.detour += choice.extra as u64 * count;
        metrics.steep_steps += long_rises(&r.path) * count;
        result.push(choice.route);
    }
    result
}
pub(super) fn through(review: &mut Review, metrics: &mut Metrics) {
    // The two endpoints do not move when a hall closes. The outdoor and
    // demolition proofs are alternatives, not three independent journeys.
    for o in &review.objects {
        if !review.proof.endpoints.contains_key(&o.id) {
            continue;
        }
        let amount = daily(o).div_ceil(3);
        let from = format!("{}-lower", o.id);
        let active = |kind: &str| match o.state {
            State::Open => matches!(kind, "indoor" | "outdoor"),
            State::Closed => kind == "outdoor",
            State::Removed => kind == "removed",
        };
        if let Some(choice) = review
            .routes
            .iter_mut()
            .filter(|r| r.from == from && active(r.kind))
            .min_by_key(|r| (exertion(&r.path), r.kind))
        {
            choice.demand = amount;
            metrics.through_trips += amount;
            if choice.kind == "indoor" {
                metrics.indoor_trips += amount;
            }
        }
    }
}
pub(super) fn deliveries(review: &mut Review, metrics: &mut Metrics) {
    // Requesting the same delivery twice must not double the estimated load.
    for o in &review.objects {
        if !o
            .doors
            .iter()
            .any(|d| !d.reserved && d.purpose == Purpose::Freight)
        {
            continue;
        }
        let amount = match o.role {
            Use::Unknown => 0,
            _ => daily(o).div_ceil(8),
        };
        let mut lines = review
            .routes
            .iter_mut()
            .filter(|r| r.kind == "freight" && r.from == o.id)
            .collect::<Vec<_>>();
        if lines.is_empty() {
            metrics.freight_unserved += amount;
            continue;
        }
        let mut seen = BTreeSet::new();
        let weights = lines
            .iter()
            .map(|r| {
                if !seen.insert(r.path.first().copied()) {
                    0
                } else {
                    (100_000 / (1 + exertion(&r.path))).max(1)
                }
            })
            .collect::<Vec<_>>();
        let allocation = split(amount, &weights);
        for (r, quota) in lines.iter_mut().zip(allocation) {
            r.demand = quota;
            metrics.freight_trips += quota;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn doors_share_daily_demand_and_one_destination_has_no_rounding_loss() {
        assert_eq!(split(5, &[1, 1, 1]), vec![2, 2, 1]);
        assert_eq!(split(5, &[4, 2, 0]), vec![3, 2, 0]);
        assert_eq!(split(0, &[40, 30, 2]), vec![0, 0, 0]);
        for n in 1..=8 {
            let weights = (1..=n).collect::<Vec<_>>();
            assert_eq!(split(54, &weights).iter().sum::<u32>(), 54);
        }
        assert_eq!(
            long_rises(&[
                [0, 0, 0],
                [1, 1, 0],
                [2, 2, 0],
                [3, 3, 0],
                [4, 4, 0],
                [5, 5, 0],
                [6, 4, 0]
            ]),
            2
        );
    }
}
