//! Typed block state representation with namespaced ID validation.
//!
//! Equality and hashing compare both the namespaced block ID and typed
//! property entries in deterministic key order, independent of insertion order
//! or any page-local palette ID.

use std::collections::BTreeMap;
use std::error::Error;
use std::fmt;

const AIR_ID: &str = "minecraft:air";

/// A typed value for a [`BlockState`] property.
///
/// Different variants with similar string forms (for example
/// `PropertyValue::Bool(true)` and `PropertyValue::String("true".into())`)
/// remain distinct under equality, ordering, and hashing.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum PropertyValue {
    Bool(bool),
    Int(i32),
    String(String),
}

impl From<bool> for PropertyValue {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<i32> for PropertyValue {
    fn from(value: i32) -> Self {
        Self::Int(value)
    }
}

impl From<&str> for PropertyValue {
    fn from(value: &str) -> Self {
        Self::String(value.to_owned())
    }
}

impl From<String> for PropertyValue {
    fn from(value: String) -> Self {
        Self::String(value)
    }
}

impl fmt::Display for PropertyValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Bool(value) => write!(f, "{value}"),
            Self::Int(value) => write!(f, "{value}"),
            Self::String(value) => f.write_str(value),
        }
    }
}

/// Errors returned when constructing or mutating a [`BlockState`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BlockStateError {
    /// The provided block ID does not match `<namespace>:<path>`.
    InvalidId(String),
    /// A property key was empty.
    EmptyPropertyKey,
    /// A strict property sequence contained the same key more than once.
    DuplicatePropertyKey(String),
}

impl fmt::Display for BlockStateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidId(id) => write!(f, "invalid namespaced block id: {id:?}"),
            Self::EmptyPropertyKey => f.write_str("block state property key must not be empty"),
            Self::DuplicatePropertyKey(key) => {
                write!(f, "duplicate block state property key: {key:?}")
            }
        }
    }
}

impl Error for BlockStateError {}

fn is_valid_namespaced_id(id: &str) -> bool {
    let Some((namespace, path)) = id.split_once(':') else {
        return false;
    };
    if namespace.is_empty() || path.is_empty() || path.contains(':') {
        return false;
    }

    let valid_namespace = namespace
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-' | b'.'));
    let valid_path = path.bytes().all(|b| {
        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-' | b'.' | b'/')
    });

    valid_namespace && valid_path
}

/// A namespaced block identifier paired with typed, canonically ordered properties.
///
/// # Examples
///
/// ```
/// use owf_world::block::{BlockState, PropertyValue};
///
/// let stairs = BlockState::new("minecraft:oak_stairs")?
///     .with_property("half", "bottom")?
///     .with_property("waterlogged", false)?;
///
/// assert_eq!(stairs.namespace(), "minecraft");
/// assert_eq!(stairs.name(), "oak_stairs");
/// assert_eq!(stairs.property("waterlogged"), Some(&PropertyValue::Bool(false)));
/// assert_eq!(
///     stairs.to_string(),
///     "minecraft:oak_stairs[half=bottom,waterlogged=false]"
/// );
/// # Ok::<(), owf_world::block::BlockStateError>(())
/// ```
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct BlockState {
    id: String,
    properties: BTreeMap<String, PropertyValue>,
}

impl BlockState {
    /// Creates a new block state with an empty property map.
    ///
    /// Returns [`BlockStateError::InvalidId`] if `id` is not a valid
    /// `<namespace>:<path>` identifier.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::block::BlockState;
    ///
    /// let stone = BlockState::new("minecraft:stone_bricks")?;
    /// assert_eq!(stone.id(), "minecraft:stone_bricks");
    /// assert!(BlockState::new("stone_bricks").is_err());
    /// # Ok::<(), owf_world::block::BlockStateError>(())
    /// ```
    pub fn new(id: impl Into<String>) -> Result<Self, BlockStateError> {
        let id = id.into();
        if !is_valid_namespaced_id(&id) {
            return Err(BlockStateError::InvalidId(id));
        }
        Ok(Self {
            id,
            properties: BTreeMap::new(),
        })
    }

    /// Creates a new block state from a validated ID and a strict property sequence.
    ///
    /// Rejects invalid IDs ([`BlockStateError::InvalidId`]), empty property keys
    /// ([`BlockStateError::EmptyPropertyKey`]), and duplicate property keys
    /// ([`BlockStateError::DuplicatePropertyKey`]). Unlike [`set_property`](Self::set_property),
    /// duplicate keys are never silently overwritten.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::block::{BlockState, BlockStateError, PropertyValue};
    ///
    /// let state = BlockState::with_properties(
    ///     "minecraft:oak_stairs",
    ///     [
    ///         ("facing", PropertyValue::from("north")),
    ///         ("waterlogged", PropertyValue::Bool(false)),
    ///     ],
    /// )?;
    /// assert_eq!(state.property("facing"), Some(&PropertyValue::from("north")));
    ///
    /// let dup = BlockState::with_properties(
    ///     "minecraft:oak_stairs",
    ///     [("facing", "north"), ("facing", "south")],
    /// );
    /// assert_eq!(dup, Err(BlockStateError::DuplicatePropertyKey(String::from("facing"))));
    /// # Ok::<(), BlockStateError>(())
    /// ```
    pub fn with_properties<I, K, V>(
        id: impl Into<String>,
        properties: I,
    ) -> Result<Self, BlockStateError>
    where
        I: IntoIterator<Item = (K, V)>,
        K: Into<String>,
        V: Into<PropertyValue>,
    {
        let mut state = Self::new(id)?;
        for (key, value) in properties {
            let key = key.into();
            if key.is_empty() {
                return Err(BlockStateError::EmptyPropertyKey);
            }
            if state.properties.contains_key(&key) {
                return Err(BlockStateError::DuplicatePropertyKey(key));
            }
            state.properties.insert(key, value.into());
        }
        Ok(state)
    }

    /// Returns the explicit `minecraft:air` block state.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::block::BlockState;
    ///
    /// let air = BlockState::air();
    /// assert!(air.is_air());
    /// assert_eq!(air.id(), "minecraft:air");
    /// ```
    pub fn air() -> Self {
        Self {
            id: String::from(AIR_ID),
            properties: BTreeMap::new(),
        }
    }

    /// Sets a typed property and returns the updated state.
    ///
    /// Returns [`BlockStateError::EmptyPropertyKey`] if `key` is empty.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::block::{BlockState, PropertyValue};
    ///
    /// let state = BlockState::new("minecraft:repeater")?
    ///     .with_property("delay", 2)?;
    /// assert_eq!(state.property("delay"), Some(&PropertyValue::Int(2)));
    /// # Ok::<(), owf_world::block::BlockStateError>(())
    /// ```
    pub fn with_property(
        mut self,
        key: impl Into<String>,
        value: impl Into<PropertyValue>,
    ) -> Result<Self, BlockStateError> {
        self.set_property(key, value)?;
        Ok(self)
    }

    /// Inserts or replaces a typed property, returning the previous value if any.
    ///
    /// Returns [`BlockStateError::EmptyPropertyKey`] if `key` is empty.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::block::{BlockState, PropertyValue};
    ///
    /// let mut state = BlockState::new("minecraft:redstone_lamp")?;
    /// assert_eq!(state.set_property("lit", false)?, None);
    /// assert_eq!(state.set_property("lit", true)?, Some(PropertyValue::Bool(false)));
    /// # Ok::<(), owf_world::block::BlockStateError>(())
    /// ```
    pub fn set_property(
        &mut self,
        key: impl Into<String>,
        value: impl Into<PropertyValue>,
    ) -> Result<Option<PropertyValue>, BlockStateError> {
        let key = key.into();
        if key.is_empty() {
            return Err(BlockStateError::EmptyPropertyKey);
        }
        Ok(self.properties.insert(key, value.into()))
    }

    /// Removes a property by key, returning the previous value if present.
    ///
    /// # Examples
    ///
    /// ```
    /// use owf_world::block::{BlockState, PropertyValue};
    ///
    /// let mut state = BlockState::new("minecraft:oak_stairs")?
    ///     .with_property("facing", "north")?;
    /// assert_eq!(state.remove_property("facing"), Some(PropertyValue::from("north")));
    /// assert_eq!(state.remove_property("facing"), None);
    /// # Ok::<(), owf_world::block::BlockStateError>(())
    /// ```
    pub fn remove_property(&mut self, key: &str) -> Option<PropertyValue> {
        self.properties.remove(key)
    }

    /// Returns the full namespaced block identifier.
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Returns the namespace portion before `:`.
    pub fn namespace(&self) -> &str {
        self.id.split_once(':').map_or("", |(ns, _)| ns)
    }

    /// Returns the path portion after `:`.
    pub fn name(&self) -> &str {
        self.id
            .split_once(':')
            .map_or(self.id.as_str(), |(_, path)| path)
    }

    /// Returns `true` if this block state's identifier is `minecraft:air`.
    pub fn is_air(&self) -> bool {
        self.id == AIR_ID
    }

    /// Returns the typed value for `key`, if present.
    pub fn property(&self, key: &str) -> Option<&PropertyValue> {
        self.properties.get(key)
    }

    /// Returns all properties in deterministic sorted key order.
    pub fn properties(&self) -> &BTreeMap<String, PropertyValue> {
        &self.properties
    }
}

impl fmt::Display for BlockState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.id)?;
        if !self.properties.is_empty() {
            f.write_str("[")?;
            for (i, (key, value)) in self.properties.iter().enumerate() {
                if i > 0 {
                    f.write_str(",")?;
                }
                write!(f, "{key}={value}")?;
            }
            f.write_str("]")?;
        }
        Ok(())
    }
}
