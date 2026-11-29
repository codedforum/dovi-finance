// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "openzeppelin-contracts/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "openzeppelin-contracts/contracts/token/ERC20/IERC20.sol";
import {DoviClaimV5} from "../src/DoviClaimV5.sol";

contract MockUSD is ERC20 {
    constructor() ERC20("USD", "USD") {}
    function mint(address to, uint256 a) external { _mint(to, a); }
}

contract DoviClaimV5Test is Test {
    MockUSD usd;
    MockUSD vibes;
    DoviClaimV5 c;
    uint256 attesterPk = 0xA11CE;
    address attester;
    address owner = makeAddr("owner");
    address feeTo = makeAddr("feeTo");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address exec = makeAddr("exec");

    function setUp() public {
        vm.warp(1_800_000_000);
        usd = new MockUSD();
        vibes = new MockUSD();
        attester = vm.addr(attesterPk);
        c = new DoviClaimV5(owner, IERC20(address(usd)), attester, feeTo, 100, 100_000, 1_000_000, 10_000_000, 50_000_000, 500_000_000);
        usd.mint(alice, 1_000e6);
        vm.prank(alice);
        usd.approve(address(c), type(uint256).max);
    }

    function _sig(bytes32 id, address recipient, uint64 deadline) internal view returns (bytes memory) {
        bytes32 h = keccak256(abi.encode(c.ATTEST_TYPEHASH(), id, recipient, deadline));
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", c.domainSeparator(), h));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(attesterPk, d);
        return abi.encodePacked(r, s, v);
    }

    function test_plain_claim_is_guaranteed_until_expiry() public {
        uint64 t0 = uint64(block.timestamp);
        uint64 expiry = t0 + 7 days;
        bytes32 id = keccak256("a");
        vm.prank(alice);
        c.createClaim(id, keccak256("bob"), 5_000_000, expiry);
        assertEq(c.reclaimAfter(id), expiry);
        vm.warp(t0 + 1 days);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        c.reclaim(id);
        vm.warp(expiry);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        c.reclaim(id);
        vm.warp(expiry + 1);
        vm.prank(alice);
        c.reclaim(id);
        assertEq(usd.balanceOf(alice), 1_000e6);
        assertEq(c.totalLocked(), 0);
    }

    function test_claim_works_before_expiry_and_after_guarantee() public {
        uint64 t0 = uint64(block.timestamp);
        bytes32 id = keccak256("b");
        vm.prank(alice);
        c.createClaim(id, keccak256("bob"), 5_000_000, t0 + 7 days);
        vm.warp(t0 + 3 days);
        uint64 dl = uint64(block.timestamp + 1 hours);
        c.claim(id, bob, dl, _sig(id, bob, dl));
        assertEq(usd.balanceOf(bob), 5_000_000);
        assertEq(usd.balanceOf(feeTo), 100_000);
    }

    function test_locked_claim_can_be_reclaimed_after_lock_until() public {
        uint64 t0 = uint64(block.timestamp);
        uint64 expiry = t0 + 7 days;
        uint64 lockUntil = t0 + 2 days;
        bytes32 id = keccak256("c");
        vm.prank(alice);
        c.createClaimLocked(id, keccak256("bob"), 5_000_000, expiry, lockUntil);
        assertEq(c.reclaimAfter(id), lockUntil);
        vm.warp(t0 + 1 days);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        c.reclaim(id);
        vm.warp(lockUntil);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        c.reclaim(id);
        vm.warp(lockUntil + 1);
        vm.prank(alice);
        c.reclaim(id);
        assertEq(c.totalLocked(), 0);
    }

    function test_lock_bounds() public {
        vm.startPrank(alice);
        vm.expectRevert(DoviClaimV5.BadLock.selector);
        c.createClaimLocked(keccak256("d"), keccak256("bob"), 1_000_000, uint64(block.timestamp + 7 days), uint64(block.timestamp));
        vm.expectRevert(DoviClaimV5.BadLock.selector);
        c.createClaimLocked(keccak256("e"), keccak256("bob"), 1_000_000, uint64(block.timestamp + 2 days), uint64(block.timestamp + 3 days));
        vm.stopPrank();
    }

    function test_batch_and_batch_locked() public {
        bytes32[] memory ids = new bytes32[](2);
        bytes32[] memory hashes = new bytes32[](2);
        uint96[] memory amounts = new uint96[](2);
        ids[0] = keccak256("f");
        ids[1] = keccak256("g");
        hashes[0] = keccak256("bob");
        hashes[1] = keccak256("bob");
        amounts[0] = 2_000_000;
        amounts[1] = 2_000_000;
        vm.prank(alice);
        c.createBatch(ids, hashes, amounts, uint64(block.timestamp + 7 days));
        assertEq(c.reclaimAfter(ids[0]), block.timestamp + 7 days);

        bytes32[] memory ids2 = new bytes32[](1);
        bytes32[] memory hashes2 = new bytes32[](1);
        uint96[] memory amounts2 = new uint96[](1);
        ids2[0] = keccak256("h");
        hashes2[0] = keccak256("bob");
        amounts2[0] = 1_000_000;
        uint64 lockUntil = uint64(block.timestamp + 1 days);
        vm.prank(alice);
        c.createBatchLocked(ids2, hashes2, amounts2, uint64(block.timestamp + 7 days), lockUntil);
        assertEq(c.reclaimAfter(ids2[0]), lockUntil);
    }

    function test_create_for_requires_executor_and_limits() public {
        vm.prank(alice);
        c.setAutoPay(2_000_000, 5_000_000);
        vm.prank(exec);
        vm.expectRevert(DoviClaimV5.NotExecutor.selector);
        c.createClaimFor(alice, keccak256("i"), keccak256("bob"), 1_000_000, uint64(block.timestamp + 1 days));
        vm.prank(owner);
        c.setExecutor(exec, true);
        vm.prank(exec);
        vm.expectRevert(DoviClaimV5.AutoPayLimit.selector);
        c.createClaimFor(alice, keccak256("j"), keccak256("bob"), 3_000_000, uint64(block.timestamp + 1 days));
        vm.prank(exec);
        c.createClaimFor(alice, keccak256("k"), keccak256("bob"), 2_000_000, uint64(block.timestamp + 1 days));
        assertEq(c.reclaimAfter(keccak256("k")), block.timestamp + 1 days);
    }

    function test_token_claim_is_guaranteed_until_expiry() public {
        vm.prank(owner);
        c.setToken(address(vibes), true, 1_000, 1_000_000, 10_000_000);
        vibes.mint(alice, 1_000_000);
        vm.prank(alice);
        vibes.approve(address(c), type(uint256).max);
        bytes32 id = keccak256("t1");
        vm.prank(alice);
        c.createTokenClaim(address(vibes), id, keccak256("bob"), 5_000, uint64(block.timestamp + 7 days));
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.Locked.selector);
        c.reclaimToken(id);
        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(alice);
        c.reclaimToken(id);
        assertEq(vibes.balanceOf(alice), 1_000_000);
    }

    function test_token_claim_claim_path() public {
        vm.prank(owner);
        c.setToken(address(vibes), true, 1_000, 1_000_000, 10_000_000);
        vibes.mint(alice, 1_000_000);
        vm.prank(alice);
        vibes.approve(address(c), type(uint256).max);
        bytes32 id = keccak256("t2");
        vm.prank(alice);
        c.createTokenClaim(address(vibes), id, keccak256("bob"), 5_000, uint64(block.timestamp + 7 days));
        uint64 dl = uint64(block.timestamp + 1 hours);
        c.claimToken(id, bob, dl, _sig(id, bob, dl));
        assertEq(vibes.balanceOf(bob), 5_000);
    }

    function test_fee_caps_pause_and_owner() public {
        assertEq(c.quoteFee(1_000_000), 100_000);
        assertEq(c.quoteFee(10_000_000), 100_000);
        assertEq(c.quoteFee(50_000_000), 500_000);
        vm.prank(alice);
        vm.expectRevert();
        c.setFee(200, 100_000);
        vm.prank(owner);
        c.setFee(150, 1_000_000);
        assertEq(c.feeBps(), 150);
        vm.prank(owner);
        c.setPaused(true);
        vm.prank(alice);
        vm.expectRevert(DoviClaimV5.PausedError.selector);
        c.createClaim(keccak256("p"), keccak256("bob"), 1_000_000, uint64(block.timestamp + 1 days));
        vm.prank(owner);
        c.setPaused(false);
    }
}
