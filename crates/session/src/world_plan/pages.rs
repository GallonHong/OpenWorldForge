//! The last successful planning snapshot belongs to one planner, never a project.
//! Compare exact inputs, including displaced geometry and the terrain apron.
//! Material-only edits reuse terrain and tree decisions even on a dirty page.
use super::*;
use owf_world::{
    PAGE_EDGE,
    materials::{Decision, Input},
};
use std::sync::Mutex;

const EDGE: usize = PAGE_EDGE as usize;
const COUNT: usize = SIDE / EDGE;
const UNAVAILABLE: &str = "世界规划缓存不可用";

#[derive(Clone, Default)]
pub struct PlanCache(Arc<Mutex<State>>);

#[derive(Default)]
struct State {
    ticket: u64,
    pages: Arc<[Page]>,
    fits: city::FitCache,
}

#[derive(PartialEq, Eq)]
struct Dependencies {
    origin: [i32; 2],
    seed: u32,
    terrain: Vec<(Arc<Region>, LandscapeLayer)>,
    paints: Vec<(Arc<Region>, Arc<MaterialGraph>)>,
}

struct Page {
    inputs: Dependencies,
    cells: Arc<[LandscapeColumn]>,
}

impl Dependencies {
    fn new(origin: [i32; 2], seed: u32, areas: &[Compiled]) -> Self {
        let mut terrain = Vec::new();
        let mut paints = Vec::new();
        let max = origin.map(|v| v + PAGE_EDGE - 1);
        for a in areas {
            if let Some(layer) = a.terrain
                && a.region
                    .intersects_columns(origin.map(|v| v - 1), max.map(|v| v + 1))
            {
                terrain.push((a.region.clone(), layer));
            }
            if let Some(graph) = &a.graph
                && !graph.is_empty()
                && a.region.intersects_columns(origin, max)
            {
                paints.push((a.region.clone(), graph.clone()));
            }
        }
        Self {
            origin,
            seed,
            terrain,
            paints,
        }
    }

    fn at(&self, i: usize) -> [i32; 2] {
        [
            self.origin[0] + (i % EDGE) as i32,
            self.origin[1] + (i / EDGE) as i32,
        ]
    }

    fn terrain(&self, stop: &Stop) -> Result<Vec<LandscapeColumn>, String> {
        let layers = self
            .terrain
            .iter()
            .map(|(_, layer)| *layer)
            .collect::<Vec<_>>();
        let mut cells = landscape::evaluate(
            self.origin,
            [EDGE; 2],
            &layers,
            |at| Ok((Some(river_valley(u64::from(self.seed), at)), false)),
            |i, at| {
                let sample = self.terrain[i].0.sample(at);
                LandscapeSample {
                    inside: sample.inside,
                    weight: sample.weight,
                    distance: sample.distance,
                }
            },
            || stop.stopped(),
        )
        .map_err(|e| {
            if stop.stopped() {
                CANCELLED.into()
            } else {
                format!("无法生成规划地表 · {e}")
            }
        })?;
        // A hand-cut clearing wins over overlapping forests. Keep other roots
        // fixed, and mark the canopy footprint as excluded for the 3D pass.
        for (i, c) in cells.iter_mut().enumerate() {
            if c.forest
                && self.terrain.iter().any(|(r, l)| {
                    matches!(l.kind, LandscapeKind::Forest { .. }) && r.contains_hole(self.at(i))
                })
            {
                c.tree = false;
                c.forest = false;
            }
        }
        Ok(cells)
    }

    fn evaluate(&self, old: Option<&Page>, stop: &Stop) -> Result<Arc<[LandscapeColumn]>, String> {
        let mut cells = if let Some(page) = old.filter(|page| {
            page.inputs.origin == self.origin
                && page.inputs.seed == self.seed
                && page.inputs.terrain == self.terrain
        }) {
            page.cells.to_vec()
        } else {
            self.terrain(stop)?
        };
        for (i, c) in cells.iter_mut().enumerate() {
            if i % EDGE == 0 && stop.stopped() {
                return Err(CANCELLED.into());
            }
            // Rebuild the overlay from the underlying ground. Removing or
            // shrinking the last brush must restore the previous layer.
            c.material = None;
            c.detail = None;
            let Some(s) = c.surface else { continue };
            let [x, z] = self.at(i);
            for (region, graph) in self.paints.iter().rev() {
                let (decision, detail) = graph.evaluate_surface(Input {
                    at: [x, s.ground(), z],
                    range: region.sample([x, z]),
                    slope: c.step.map(|step| f64::from(step).atan().to_degrees()),
                    ground: true,
                    protected: c.protected,
                    excluded: s.water().is_some() || c.leak,
                });
                if let Decision::Paint(id) = decision {
                    c.material = Some(id);
                    c.detail = detail;
                    break;
                }
            }
        }
        Ok(cells.into())
    }
}

impl PlanCache {
    #[cfg(test)]
    pub(super) fn fit_hits(&self) -> usize {
        self.0.lock().unwrap().fits.hits
    }

    pub(super) fn solve(&self, mut doc: Document, stop: &Stop) -> Result<Solution, String> {
        let seed = doc.seed;
        let nature = nature::prepare(&mut doc)?;
        let city = doc.city.take();
        let (areas, diagnostics) = compile(doc, stop)?;
        let (ticket, previous, mut fits) = {
            let mut state = self.0.lock().map_err(|_| UNAVAILABLE)?;
            if stop.stopped() {
                return Err(CANCELLED.into());
            }
            state.ticket = state.ticket.wrapping_add(1);
            (state.ticket, state.pages.clone(), state.fits.clone())
        };
        let mut next = Vec::with_capacity(COUNT * COUNT);
        let mut cells = vec![LandscapeColumn::default(); SIDE * SIDE];
        let mut stats = Stats::default();
        for p in 0..COUNT * COUNT {
            if stop.stopped() {
                return Err(CANCELLED.into());
            }
            let (x, z) = ((p % COUNT) * EDGE, (p / COUNT) * EDGE);
            let origin = [ORIGIN[0] + x as i32, ORIGIN[1] + z as i32];
            let inputs = Dependencies::new(origin, seed, &areas);
            let old = previous.get(p);
            let data = if let Some(hit) = old.filter(|page| page.inputs == inputs) {
                stats.reused_pages += 1;
                hit.cells.clone()
            } else {
                stats.recomputed_pages += 1;
                inputs.evaluate(old, stop)?
            };
            for (row, source) in data.as_chunks::<EDGE>().0.iter().enumerate() {
                let start = x + (z + row) * SIDE;
                cells[start..start + EDGE].copy_from_slice(source);
            }
            next.push(Page {
                inputs,
                cells: data,
            });
        }
        // Only pristine source pages belong in the cache. A moved street must
        // reveal its underlying terrain instead of reusing yesterday's asphalt.
        let prior = city
            .as_ref()
            .map(city::local::reference)
            .transpose()?
            .flatten();
        let reference_cells = prior.as_ref().map(|_| cells.clone());
        let mut city = city
            .map(|cfg| {
                city::plan(
                    cfg,
                    seed,
                    &areas,
                    &mut cells,
                    |at| nature::protected(&nature, at),
                    &mut fits,
                    stop,
                )
            })
            .transpose()?;
        let setup = nature;
        let nature = nature::compose(setup.as_ref(), &mut cells, stop)?;
        stats.painted = cells.iter().filter(|c| c.material.is_some()).count();
        stats.trees = cells.iter().filter(|c| c.tree).count();
        if areas
            .iter()
            .any(|a| a.graph.as_ref().is_some_and(|g| g.has_details()))
        {
            // Cached pages retain local candidates. Resolve neighbouring crowns
            // only after all pages, including unchanged ones, have been joined.
            let (plants, decorations) =
                crate::landscape_mesh::resolve_details(&mut cells, || stop.stopped())?;
            stats.plants = Some(plants);
            stats.decorations = Some(decorations);
        }
        if let (Some((source, focus)), Some(mut previous), Some(report)) =
            (prior, reference_cells, &mut city)
            && report.valid
            && !city::local::pending(report)
        {
            let reference = city::plan(
                source,
                seed,
                &areas,
                &mut previous,
                |p| nature::protected(&setup, p),
                &mut city::FitCache::default(),
                stop,
            )?;
            if !reference.valid {
                return Err("此前的街区无法重新验证，请恢复上一份有效草稿".into());
            }
            let old_nature = nature::compose(setup.as_ref(), &mut previous, stop)?;
            if areas
                .iter()
                .any(|a| a.graph.as_ref().is_some_and(|g| g.has_details()))
            {
                crate::landscape_mesh::resolve_details(&mut previous, || stop.stopped())?;
            }
            let mut old = nature::volume(&previous, old_nature.as_ref(), stop)?;
            reference.construct(&mut old, stop)?;
            let mut new = nature::volume(&cells, nature.as_ref(), stop)?;
            report.construct(&mut new, stop)?;
            city::local::validate(reference, report, &focus, old, new, stop)?;
        }
        let mut state = self.0.lock().map_err(|_| UNAVAILABLE)?;
        if stop.stopped() || state.ticket != ticket {
            return Err(CANCELLED.into());
        }
        state.pages = next.into();
        match &city {
            Some(c) if c.valid => state.fits = fits,
            None => state.fits = Default::default(),
            _ => {}
        }
        Ok(Solution {
            city,
            nature,
            cells,
            diagnostics,
            stats,
        })
    }
}
